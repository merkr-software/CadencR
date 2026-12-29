//! Relay newline-delimited ACP while the agent, client, and tools can all reply.

mod journal;
mod pending_requests;
mod prompt_failures;
mod unprompted;
mod writer;

use std::cell::RefCell;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{ExitCode, ExitStatus, Stdio};
use std::time::Duration;

use cadencr_provider_sdk::ProviderError;
use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, BufReader, Lines};
use tokio::process::Child;
use tokio::sync::Notify;
use tokio::time::{Instant, Sleep};

use crate::access::AccessMode;
use crate::cli;
use crate::config::{ConfigMapper, HostConfigAction};
use crate::events::{native_brain, AgentAction, EventMapper};
use crate::guardrails::{GuardrailContext, PathEnv};
use crate::worktree;
use journal::{JournalPoller, JournalTracker, JOURNAL_POLL_INTERVAL};
use pending_requests::PendingRequests;
use prompt_failures::PromptFailures;
use unprompted::{ConversationCleaner, UnpromptedSessions};
use writer::PipeWriter;

const STOP_GRACE: Duration = Duration::from_secs(1);
const CHILD_FLUSH_GRACE: Duration = Duration::from_millis(250);

struct FrameMapper {
    config: ConfigMapper,
    events: EventMapper,
    pending: PendingRequests,
    failures: PromptFailures,
    unprompted: UnpromptedSessions,
    process_cwd: PathBuf,
    path_env: PathEnv,
}

impl FrameMapper {
    fn new(brain: Option<PathBuf>, process_cwd: PathBuf, path_env: PathEnv) -> Self {
        Self {
            config: ConfigMapper::default(),
            events: EventMapper::new(brain),
            pending: PendingRequests::default(),
            failures: PromptFailures::default(),
            unprompted: UnpromptedSessions::default(),
            process_cwd,
            path_env,
        }
    }
}

pub async fn run(binary: &Path, args: &[OsString]) -> Result<ExitCode, ProviderError> {
    let process_cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let brain = native_brain(args);
    let path_env = PathEnv::from_env(brain.clone());
    let extra_add_dirs = worktree::extra_add_dir_args(&process_cwd, path_env.home.as_deref(), args);

    let mut command = cli::command(binary);
    command
        .arg("acp")
        .args(&extra_add_dirs)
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
    let mut mapper = FrameMapper::new(brain.clone(), process_cwd, path_env);
    if args.is_empty() {
        if let Some(home) = mapper.path_env.home.clone() {
            mapper.events.set_mcp_config_home(home);
        }
    }
    let state = RefCell::new(mapper);
    let host_changed = Notify::new();
    let cleaner = ConversationCleaner::new(binary, args);
    let child_writer = PipeWriter::spawn(child_input, "Antigravity");
    let host_writer = PipeWriter::spawn(tokio::io::stdout(), "Cadencr");
    let (agent_ended, result) = tokio::select! {
        result = relay_host(tokio::io::stdin(), &child_writer, &host_writer, &state, &host_changed) => {
            let child_died = result
                .as_ref()
                .is_err_and(|err| err.kind() == io::ErrorKind::BrokenPipe);
            (child_died, result)
        }
        result = relay_agent(child_output, &host_writer, &child_writer, &state, &host_changed, JournalTracker::new(brain), &cleaner) => (true, result),
        result = stop_signal() => (false, result),
    };
    let child_flush = child_writer.finish(CHILD_FLUSH_GRACE).await;
    let status = stop_child(&mut child).await;
    if agent_ended {
        return Err(agent_ended_error(&state, host_writer, result, status).await);
    }
    let host_flush = host_writer.finish(STOP_GRACE).await;
    result?;
    host_flush?;
    let status = status?;
    if !status.success() {
        child_flush?;
    }
    Ok(ExitCode::SUCCESS)
}

/// `agy` closed its side or the relay with it failed: answer every request
/// the host still waits on, then say why the connector stops.
async fn agent_ended_error(
    state: &RefCell<FrameMapper>,
    host_writer: PipeWriter,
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
    for reply in replies {
        answered = host_writer.send(reply).await;
        if answered.is_err() {
            break;
        }
    }
    let flushed = host_writer.finish(STOP_GRACE).await;
    let answered = answered.and(flushed);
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

async fn relay_host(
    reader: impl AsyncRead + Unpin,
    child_writer: &PipeWriter,
    host_writer: &PipeWriter,
    state: &RefCell<FrameMapper>,
    host_changed: &Notify,
) -> io::Result<()> {
    let mut lines = BufReader::new(reader).lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let mut message = parse_message(&line, "Cadencr")?;
        let action = {
            let mut state = state.borrow_mut();
            let action = state.config.handle_host(&mut message);
            if matches!(action, HostConfigAction::Forward) {
                state.pending.observe_host(&message);
                state.failures.observe_host(&message);
                state.unprompted.observe_host(&message);
                state.events.map_host(&mut message);
            }
            action
        };
        match action {
            HostConfigAction::Forward => {
                host_changed.notify_one();
                child_writer.send(message).await?;
            }
            HostConfigAction::Reply(reply) => host_writer.send(reply).await?,
            HostConfigAction::Drop => {}
        }
    }
    Ok(())
}

async fn relay_agent(
    reader: impl AsyncRead + Unpin,
    host_writer: &PipeWriter,
    child_writer: &PipeWriter,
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
                    forward_agent_line(&line, host_writer, child_writer, state, cleaner).await?;
                }
                AgentInput::DetachedDeadline => {
                    let frame = {
                        let mut mapper = state.borrow_mut();
                        mapper.events.take_completed_detached_reply(Instant::now())
                            .or_else(|| mapper.events.take_finished_work())
                    };
                    if let Some(frame) = frame {
                        host_writer.send(frame).await?;
                    }
                }
                AgentInput::WorkFinished => {
                    let frame = state.borrow_mut().events.take_finished_work();
                    if let Some(frame) = frame {
                        host_writer.send(frame).await?;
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
                    host_writer.send(frame).await?;
                }
            }
            () = std::future::ready(()), if !poller.queued.is_empty() => {
                if let Some(mut frame) = poller.queued.pop_front() {
                    let forward = state.borrow().events.can_forward_subagent(&frame);
                    if forward {
                        state.borrow_mut().events.observe_child(&mut frame);
                        host_writer.send(frame).await?;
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
    host_writer: &PipeWriter,
    child_writer: &PipeWriter,
    state: &RefCell<FrameMapper>,
    cleaner: &ConversationCleaner,
) -> io::Result<()> {
    if line.trim().is_empty() {
        return Ok(());
    }
    let message = parse_message(line, "Antigravity")?;
    let messages = state.borrow_mut().failures.observe_agent(message);
    for mut message in messages {
        let (action, discard) = {
            let mut mapper = state.borrow_mut();
            let mapper = &mut *mapper;
            mapper.pending.observe_agent(&message);
            mapper.config.map_agent(&mut message);
            let action = if message.get("method").and_then(Value::as_str)
                == Some("session/request_permission")
            {
                let session_id = message.pointer("/params/sessionId").and_then(Value::as_str);
                let info = mapper.config.guardrail_info(session_id);
                let ctx = (info.access != AccessMode::Default).then(|| {
                    let cwd = info.cwd.unwrap_or(mapper.process_cwd.as_path());
                    GuardrailContext::for_session(info.access, info.mode, cwd, &mapper.path_env)
                });
                mapper
                    .events
                    .map_agent_with_guardrails(&mut message, ctx.as_ref())
            } else {
                mapper.events.map_agent_with_guardrails(&mut message, None)
            };
            let discard = mapper.unprompted.observe_agent(&message);
            (action, discard)
        };
        // Before the reply: once the host has it, it stops this connector.
        if let Some(discard) = discard {
            cleaner.discard(&discard).await;
        }
        match action {
            AgentAction::ForwardToHost => host_writer.send(message).await?,
            AgentAction::ReplyToChild(reply) => child_writer.send(reply).await?,
        }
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

fn parse_message(line: &str, sender: &str) -> io::Result<Value> {
    serde_json::from_str(line).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{sender} sent an invalid ACP message: {error}"),
        )
    })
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
    use tokio::io::AsyncWriteExt;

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
