//! Relay newline-delimited ACP while the agent, client, and tools can all reply.

mod journal;
mod pending_requests;
mod prompt_failures;
mod unprompted;

use std::cell::RefCell;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{ExitCode, ExitStatus, Stdio};
use std::time::Duration;

use cadencr_provider_sdk::ProviderError;
use serde_json::Value;
use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, Lines,
};
use tokio::process::Child;
use tokio::sync::Notify;
use tokio::time::{Instant, Sleep};

use crate::cli;
use crate::config::ConfigMapper;
use crate::events::{native_brain, EventMapper};
use journal::{JournalPoller, JournalTracker, JOURNAL_POLL_INTERVAL};
use pending_requests::PendingRequests;
use prompt_failures::PromptFailures;
use unprompted::{ConversationCleaner, UnpromptedSessions};

const STOP_GRACE: Duration = Duration::from_secs(1);

struct FrameMapper {
    config: ConfigMapper,
    events: EventMapper,
    pending: PendingRequests,
    failures: PromptFailures,
    unprompted: UnpromptedSessions,
}

impl FrameMapper {
    fn new(brain: Option<PathBuf>) -> Self {
        Self {
            config: ConfigMapper::default(),
            events: EventMapper::new(brain),
            pending: PendingRequests::default(),
            failures: PromptFailures::default(),
            unprompted: UnpromptedSessions::default(),
        }
    }
}

pub async fn run(binary: &Path, args: &[OsString]) -> Result<ExitCode, ProviderError> {
    let mut command = cli::command(binary);
    command
        .arg("acp")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    // Inherit the service's managed process group, so host shutdown also
    // reaches agy and its workers if the connector itself cannot respond.
    let mut child = command.spawn().map_err(|error| {
        ProviderError::new(format!(
            "Could not start Antigravity CLI (`agy acp`): {error}"
        ))
    })?;
    let (Some(child_input), Some(child_output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(ProviderError::new(
            "Antigravity CLI stdio pipes were unavailable.",
        ));
    };
    let brain = native_brain(args);
    let mut mapper = FrameMapper::new(brain.clone());
    if args.is_empty() {
        if let Some(home) = std::env::var_os("HOME") {
            mapper.events.set_mcp_config_home(PathBuf::from(home));
        }
    }
    let state = RefCell::new(mapper);
    let host_changed = Notify::new();
    let cleaner = ConversationCleaner::new(binary, args);
    let mut host_output = tokio::io::stdout();
    let (agent_ended, result) = tokio::select! {
        result = relay_lines(tokio::io::stdin(), child_input, "Cadencr", |message| {
            let mut state = state.borrow_mut();
            state.pending.observe_host(message);
            state.failures.observe_host(message);
            state.unprompted.observe_host(message);
            state.config.map_host(message);
            state.events.map_host(message);
            host_changed.notify_one();
        }) => (false, result),
        result = relay_agent(child_output, &mut host_output, &state, &host_changed, JournalTracker::new(brain), &cleaner) => (true, result),
        result = stop_signal() => (false, result),
    };
    let status = stop_child(&mut child).await;
    if agent_ended {
        return Err(agent_ended_error(&state, &mut host_output, result, status).await);
    }
    result?;
    status?;
    Ok(ExitCode::SUCCESS)
}

/// `agy` closed its side or the relay with it failed: answer every request
/// the host still waits on, then say why the connector stops.
async fn agent_ended_error(
    state: &RefCell<FrameMapper>,
    host_output: &mut (impl AsyncWrite + Unpin),
    relay: io::Result<()>,
    status: io::Result<ExitStatus>,
) -> ProviderError {
    // An unreadable frame or a failed write ends the relay with agy still
    // running (stopped since): its exit status would not say why.
    let reason = match (&relay, &status) {
        (Err(error), _) => format!("Antigravity CLI connection failed: {error}"),
        (Ok(()), Ok(status)) => format!("Antigravity CLI exited ({status})"),
        (Ok(()), Err(_)) => "Antigravity CLI exited".to_owned(),
    };
    let replies = {
        let mut state = state.borrow_mut();
        let mut replies = state.failures.take_held();
        replies.extend(state.pending.fail_all(&reason));
        replies
    };
    let mut answered = Ok(());
    for reply in &replies {
        answered = write_message(host_output, reply).await;
        if answered.is_err() {
            break;
        }
    }
    let error = match (relay, status) {
        (Err(error), _) | (Ok(()), Err(error)) => ProviderError::from(error),
        (Ok(()), Ok(status)) => ProviderError::new(format!(
            "Antigravity CLI closed the ACP connection ({status})."
        )),
    };
    match answered {
        Ok(()) => error,
        Err(write) => ProviderError::new(format!(
            "{error} Its pending requests could not be answered: {write}"
        )),
    }
}

async fn relay_agent(
    reader: impl AsyncRead + Unpin,
    mut writer: impl AsyncWrite + Unpin,
    state: &RefCell<FrameMapper>,
    host_changed: &Notify,
    tracker: JournalTracker,
    cleaner: &ConversationCleaner,
) -> io::Result<()> {
    let mut lines = BufReader::new(reader).lines();
    let mut poll = tokio::time::interval(JOURNAL_POLL_INTERVAL);
    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut poller = JournalPoller::new(tracker);
    let mut detached_deadline = None;
    let detached_timer = tokio::time::sleep_until(Instant::now());
    tokio::pin!(detached_timer);
    loop {
        let deadline = state.borrow().events.next_deadline();
        if deadline != detached_deadline {
            if let Some(deadline) = deadline {
                detached_timer.as_mut().reset(deadline);
            }
            detached_deadline = deadline;
        }
        let timer = detached_deadline.map(|_| detached_timer.as_mut());
        let release = state.borrow().events.has_work_release();
        // The journal tick runs only while a read has something to do, so
        // an idle connection does not wake four times a second.
        let journal_due = poller.wants_tick(state);
        tokio::select! {
            event = next_agent_input(&mut lines, timer, release) => match event? {
                AgentInput::Line(None) => return Ok(()),
                AgentInput::Line(Some(line)) => {
                    forward_agent_line(&line, &mut writer, state, cleaner).await?;
                }
                AgentInput::DetachedDeadline => {
                    let frame = {
                        let mut mapper = state.borrow_mut();
                        mapper.events.take_completed_detached_reply(Instant::now())
                            .or_else(|| mapper.events.take_finished_work())
                    };
                    if let Some(frame) = frame {
                        write_message(&mut writer, &frame).await?;
                    }
                }
                AgentInput::WorkFinished => {
                    let frame = state.borrow_mut().events.take_finished_work();
                    if let Some(frame) = frame {
                        write_message(&mut writer, &frame).await?;
                    }
                }
            },
            () = host_changed.notified() => {}
            result = async {
                match poller.reading.as_mut() {
                    Some(task) => task.await,
                    None => std::future::pending().await,
                }
            } => {
                let (finished, output) = result.map_err(io::Error::other)?;
                for frame in poller.finish(state, finished, output) {
                    write_message(&mut writer, &frame).await?;
                }
            }
            () = std::future::ready(()), if !poller.queued.is_empty() => {
                if let Some(mut frame) = poller.queued.pop_front() {
                    let forward = state.borrow().events.can_forward_subagent(&frame);
                    if forward {
                        state.borrow_mut().events.observe_child(&mut frame);
                        write_message(&mut writer, &frame).await?;
                    }
                }
            }
            _ = poll.tick(), if journal_due => {
                poller.start(state);
            }
        }
    }
}

async fn forward_agent_line(
    line: &str,
    writer: &mut (impl AsyncWrite + Unpin),
    state: &RefCell<FrameMapper>,
    cleaner: &ConversationCleaner,
) -> io::Result<()> {
    if line.trim().is_empty() {
        return Ok(());
    }
    let message = parse_message(line, "Antigravity")?;
    let messages = state.borrow_mut().failures.observe_agent(message);
    for mut message in messages {
        let discard = {
            let mut state = state.borrow_mut();
            state.pending.observe_agent(&message);
            state.config.map_agent(&mut message);
            state.events.map_agent(&mut message);
            state.unprompted.observe_agent(&message)
        };
        // Before the reply: once the host has it, it stops this connector.
        if let Some(discard) = discard {
            cleaner.discard(&discard).await;
        }
        write_message(writer, &message).await?;
    }
    Ok(())
}

enum AgentInput {
    Line(Option<String>),
    DetachedDeadline,
    WorkFinished,
}

async fn next_agent_input(
    lines: &mut Lines<impl AsyncBufRead + Unpin>,
    timer: Option<Pin<&mut Sleep>>,
    release: bool,
) -> io::Result<AgentInput> {
    tokio::select! {
        biased;
        // Buffered continuation can replace a timer or carry the release on
        // its own boundary, including after output backpressure.
        line = lines.next_line() => line.map(AgentInput::Line),
        () = async {
            match timer {
                Some(timer) => timer.await,
                None => std::future::pending().await,
            }
        } => Ok(AgentInput::DetachedDeadline),
        () = std::future::ready(()), if release => Ok(AgentInput::WorkFinished),
    }
}

async fn relay_lines<R, W>(
    reader: R,
    mut writer: W,
    sender: &str,
    mut map: impl FnMut(&mut Value),
) -> io::Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut lines = BufReader::new(reader).lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let mut message = parse_message(&line, sender)?;
        map(&mut message);
        write_message(&mut writer, &message).await?;
    }
    Ok(())
}

fn parse_message(line: &str, sender: &str) -> io::Result<Value> {
    serde_json::from_str(line).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{sender} sent an invalid ACP message: {error}"),
        )
    })
}

async fn write_message(writer: &mut (impl AsyncWrite + Unpin), message: &Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(message)?;
    bytes.push(b'\n');
    writer.write_all(&bytes).await?;
    writer.flush().await
}

async fn stop_child(child: &mut Child) -> io::Result<ExitStatus> {
    // Closing stdin lets agy save session state and exit normally.
    match tokio::time::timeout(STOP_GRACE, child.wait()).await {
        Ok(result) => result,
        Err(_) => {
            child.kill().await?;
            child.wait().await
        }
    }
}

#[cfg(unix)]
async fn stop_signal() -> io::Result<()> {
    use tokio::signal::unix::{signal, SignalKind};
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    tokio::select! {
        _ = terminate.recv() => (),
        _ = interrupt.recv() => (),
    }
    Ok(())
}

#[cfg(not(unix))]
async fn stop_signal() -> io::Result<()> {
    tokio::signal::ctrl_c().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn buffered_native_continuation_precedes_an_expired_deadline() {
        let (mut native, reader) = tokio::io::duplex(64);
        native.write_all(b"buffered continuation\n").await.unwrap();
        let mut lines = BufReader::new(reader).lines();
        let timer = tokio::time::sleep_until(Instant::now());
        tokio::pin!(timer);
        timer.as_mut().await;

        let event = next_agent_input(&mut lines, Some(timer.as_mut()), false)
            .await
            .unwrap();
        assert!(matches!(event, AgentInput::Line(Some(line)) if line == "buffered continuation"));
        let event = next_agent_input(&mut lines, Some(timer.as_mut()), false)
            .await
            .unwrap();
        assert!(matches!(event, AgentInput::DetachedDeadline));
    }

    #[tokio::test]
    async fn buffered_native_continuation_precedes_a_ready_work_release() {
        let (mut native, reader) = tokio::io::duplex(64);
        native.write_all(b"buffered continuation\n").await.unwrap();
        let mut lines = BufReader::new(reader).lines();

        let event = next_agent_input(&mut lines, None, true).await.unwrap();
        assert!(matches!(event, AgentInput::Line(Some(line)) if line == "buffered continuation"));
        let event = next_agent_input(&mut lines, None, true).await.unwrap();
        assert!(matches!(event, AgentInput::WorkFinished));
    }
}
