//! Relay newline-delimited ACP while the agent, client, and tools can all reply.

mod journal;
mod pending_requests;
mod process;
mod prompt_failures;
mod unprompted;
mod writer;

use std::cell::RefCell;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{ExitCode, ExitStatus};
use std::time::Duration;

use cadencr_provider_sdk::ProviderError;
use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, BufReader, Lines};
use tokio::sync::Notify;
use tokio::time::{Instant, Sleep};

use crate::access::AccessMode;
use crate::config::{ConfigMapper, HostConfigAction};
use crate::events::{native_brain, AgentAction, EventMapper};
use crate::guardrails::{lexical_normalize, resolve_physical_path, GuardrailContext, PathEnv};
use crate::worktree;
use journal::{JournalPoller, JournalTracker, JOURNAL_POLL_INTERVAL};
use pending_requests::PendingRequests;
use process::{reject_incompatible_provider_args, spawn_acp_child, stop_child, stop_signal};
use prompt_failures::PromptFailures;
use unprompted::{ConversationCleaner, UnpromptedSessions};
use writer::{PipeSender, PipeTask};

const STOP_GRACE: Duration = Duration::from_secs(1);
const CHILD_FLUSH_GRACE: Duration = Duration::from_millis(250);

struct FrameMapper {
    config: ConfigMapper,
    events: EventMapper,
    pending: PendingRequests,
    failures: PromptFailures,
    unprompted: UnpromptedSessions,
    process_cwd: PathBuf,
    canonical_process_cwd: Option<PathBuf>,
    path_env: PathEnv,
}

impl FrameMapper {
    fn new(brain: Option<PathBuf>, process_cwd: PathBuf, path_env: PathEnv) -> Self {
        let process_cwd = lexical_normalize(&process_cwd);
        let canonical_process_cwd = resolve_physical_path(&process_cwd);
        Self {
            config: ConfigMapper::default(),
            events: EventMapper::new(brain),
            pending: PendingRequests::default(),
            failures: PromptFailures::default(),
            unprompted: UnpromptedSessions::default(),
            process_cwd,
            canonical_process_cwd,
            path_env,
        }
    }
}

pub async fn run(binary: &Path, args: &[OsString]) -> Result<ExitCode, ProviderError> {
    reject_incompatible_provider_args(args)?;
    let process_cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let brain = native_brain(args);
    let path_env = PathEnv::from_env(brain.clone());
    let extra_add_dirs = worktree::extra_add_dir_args(&process_cwd, path_env.home.as_deref(), args);
    let (mut child, child_input, child_output) = spawn_acp_child(binary, &extra_add_dirs, args)?;
    let mut mapper = FrameMapper::new(brain.clone(), process_cwd, path_env);
    if args.is_empty() {
        if let Some(home) = mapper.path_env.home.clone() {
            mapper.events.set_mcp_config_home(home);
        }
    }
    let state = RefCell::new(mapper);
    let host_changed = Notify::new();
    let cleaner = ConversationCleaner::new(binary, args);
    let (child_tx, mut child_writer) = PipeTask::spawn(child_input, "Antigravity");
    let (host_tx, mut host_writer) = PipeTask::spawn(tokio::io::stdout(), "Cadencr");
    let (agent_ended, result) = tokio::select! {
        stop = relay_host(tokio::io::stdin(), &child_tx, &host_tx, &state, &host_changed) => match stop {
            HostRelayStop::ChildPipeClosed(err) => (true, Err(err)),
            HostRelayStop::HostEnded(result) => (false, result),
        },
        result = relay_agent(child_output, &host_tx, &child_tx, &state, &host_changed, JournalTracker::new(brain), &cleaner) => (true, result),
        result = child_writer.wait_exited() => (true, result),
        result = host_writer.wait_exited() => (false, result),
        result = stop_signal() => (false, result),
    };
    let child_flush = child_writer.finish(child_tx, CHILD_FLUSH_GRACE).await;
    let status = stop_child(&mut child, STOP_GRACE).await;
    if agent_ended {
        return Err(agent_ended_error(&state, host_tx, host_writer, result, status).await);
    }
    let host_flush = host_writer.finish(host_tx, STOP_GRACE).await;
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
    host_tx: PipeSender,
    host_writer: PipeTask,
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
    let answered = host_writer
        .deliver_and_finish(host_tx, replies, STOP_GRACE)
        .await;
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

enum HostRelayStop {
    HostEnded(io::Result<()>),
    ChildPipeClosed(io::Error),
}

async fn relay_host(
    reader: impl AsyncRead + Unpin,
    child_tx: &PipeSender,
    host_tx: &PipeSender,
    state: &RefCell<FrameMapper>,
    host_changed: &Notify,
) -> HostRelayStop {
    let mut lines = BufReader::new(reader).lines();
    loop {
        let line = match lines.next_line().await {
            Ok(Some(line)) => line,
            Ok(None) => return HostRelayStop::HostEnded(Ok(())),
            Err(err) => return HostRelayStop::HostEnded(Err(err)),
        };
        if line.trim().is_empty() {
            continue;
        }
        let mut message = match parse_message(&line, "Cadencr") {
            Ok(message) => message,
            Err(err) => return HostRelayStop::HostEnded(Err(err)),
        };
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
                if let Err(err) = child_tx.send(message).await {
                    return HostRelayStop::ChildPipeClosed(err);
                }
            }
            HostConfigAction::Reply(reply) => {
                if let Err(err) = host_tx.send(reply).await {
                    return HostRelayStop::HostEnded(Err(err));
                }
            }
            HostConfigAction::Drop => {}
        }
    }
}

async fn relay_agent(
    reader: impl AsyncRead + Unpin,
    host_tx: &PipeSender,
    child_tx: &PipeSender,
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
                    forward_agent_line(&line, host_tx, child_tx, state, cleaner).await?;
                }
                AgentInput::DetachedDeadline => {
                    let frame = {
                        let mut mapper = state.borrow_mut();
                        mapper.events.take_completed_detached_reply(Instant::now())
                            .or_else(|| mapper.events.take_finished_work())
                    };
                    if let Some(frame) = frame {
                        host_tx.send(frame).await?;
                    }
                }
                AgentInput::WorkFinished => {
                    let frame = state.borrow_mut().events.take_finished_work();
                    if let Some(frame) = frame {
                        host_tx.send(frame).await?;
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
                    host_tx.send(frame).await?;
                }
            }
            () = std::future::ready(()), if !poller.queued.is_empty() => {
                if let Some(mut frame) = poller.queued.pop_front() {
                    let forward = state.borrow().events.can_forward_subagent(&frame);
                    if forward {
                        state.borrow_mut().events.observe_child(&mut frame);
                        host_tx.send(frame).await?;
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
    host_tx: &PipeSender,
    child_tx: &PipeSender,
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
                    let (cwd, canonical_cwd) = match info.cwd {
                        Some(cwd) => (cwd, info.canonical_cwd),
                        None => (
                            mapper.process_cwd.as_path(),
                            mapper.canonical_process_cwd.as_deref(),
                        ),
                    };
                    GuardrailContext::for_session_cached(
                        info.access,
                        info.mode,
                        cwd,
                        canonical_cwd,
                        &mapper.path_env,
                    )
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
            AgentAction::ForwardToHost => host_tx.send(message).await?,
            AgentAction::ReplyToChild(reply) => child_tx.send(reply).await?,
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
