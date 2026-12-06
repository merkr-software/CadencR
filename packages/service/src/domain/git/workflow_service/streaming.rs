//! Shared streaming machinery for the Git actions a user can send to the
//! background: `commit` and `push` (PTY output), `merge` and `update`
//! (captured output, forwarded once each step finishes).
//!
//! Every operation follows the same pipeline:
//!   1. Snapshot WS subscribers for the feature once up front.
//!   2. Spin up an mpsc channel the run writes its output chunks into.
//!   3. Fanout task drains that channel and broadcasts each chunk as a
//!      `<op>.output` envelope to the snapshotted senders.
//!   4. Emit a `<op>.start` envelope, push a synthetic header line into
//!      the channel so the dialog has something to render immediately,
//!      run the operation, then emit a `<op>.complete` envelope.
//!
//! This module owns steps (1)–(4) generically; callers supply only:
//!   - the operation name (used as the WS `action` prefix),
//!   - the synthetic header line (empty when the caller emits its own),
//!   - the closure that actually runs the git command.
//!
//! The pre-extraction `commit_push.rs` / `push.rs` versions of this logic
//! were byte-for-byte equivalent except for the action string and header
//! text — keep them in lock-step here so a change to the envelope shape
//! (e.g. adding a field) lands on both surfaces simultaneously.

use crate::shared::discard::{cleanup, IgnoreClosed};
use std::future::Future;

use axum::extract::ws::Message;
use tokio::sync::mpsc;

use crate::app_state::AppState;
use crate::domain::git::watcher::GitWatcherRegistry;
use crate::domain::ws_session::protocol::WsEnvelope;
use crate::error::AppError;

/// Sender half of a run's output channel: `(stream, chunk)` pairs.
pub(super) type OutputTx = mpsc::UnboundedSender<(String, String)>;

/// Outcome of a streamed git operation. The caller turns this into the
/// HTTP response body and the `<op>.complete` envelope payload. The
/// snapshotted senders are returned so the caller can broadcast the
/// terminal envelope to the *same* subscriber set that received the
/// streaming output (no late-joiner re-snapshot).
pub(super) struct StreamedOperation {
    pub success: bool,
    pub error: Option<String>,
    pub senders: Vec<mpsc::UnboundedSender<Message>>,
}

/// [`StreamedOperation`] for a run that returns a structured result
/// (`merge`, `update`) instead of plain success.
pub(super) struct StreamedRun<T> {
    pub result: Result<T, AppError>,
    pub senders: Vec<mpsc::UnboundedSender<Message>>,
}

/// Run a streamed git operation whose result is only success or failure.
/// See [`stream_git_run`].
pub(super) async fn stream_git_operation<F, Fut>(
    state: &AppState,
    feature_id: i64,
    op: GitStreamOp,
    header: String,
    run: F,
) -> StreamedOperation
where
    F: FnOnce(OutputTx) -> Fut,
    Fut: Future<Output = Result<(), AppError>>,
{
    let StreamedRun { result, senders } = stream_git_run(state, feature_id, op, header, run).await;
    StreamedOperation {
        success: result.is_ok(),
        error: result.err().map(|e| e.to_string()),
        senders,
    }
}

/// Run a git operation end-to-end with WS broadcasting.
///
/// `op` is the WS action prefix (`"commit"` → `commit.start`, `commit.output`,
/// later `commit.complete`). `header` is a synthetic stdout line broadcast
/// before the real command produces anything, so the dialog renders
/// immediately; an empty header is skipped for callers that only know the
/// command once `run` has resolved its inputs. `run` receives the chunk
/// sender and returns the underlying git result.
///
/// Caller is responsible for broadcasting `<op>.complete` (often after
/// post-processing the error, e.g. appending an ssh diagnostic). Use
/// [`broadcast_complete`] with the returned `senders` to keep the
/// envelope shape consistent across callers.
pub(super) async fn stream_git_run<T, F, Fut>(
    state: &AppState,
    feature_id: i64,
    op: GitStreamOp,
    header: String,
    run: F,
) -> StreamedRun<T>
where
    F: FnOnce(OutputTx) -> Fut,
    Fut: Future<Output = Result<T, AppError>>,
{
    let senders = state.git_watcher.snapshot_subscribers(feature_id).await;
    let (output_tx, output_rx) = mpsc::unbounded_channel::<(String, String)>();
    let fanout = tokio::spawn(fanout_chunks(senders.clone(), feature_id, op, output_rx));

    let start_env = WsEnvelope::new(
        "git",
        op.start_action(),
        serde_json::json!({ "feature_id": feature_id }),
    );
    GitWatcherRegistry::broadcast_to_senders(&senders, &start_env);

    // Synthetic header so the dialog has a first line the moment the user
    // clicks Commit/Push, even if the real command takes a moment to emit
    // anything. Doubles as a smoke signal: missing header in the terminal
    // pane means the WS pipeline is broken, not the PTY reader.
    emit_output(&output_tx, "stdout", header);

    let result = run(output_tx).await;
    // `run` owns the only sender clone we keep alive — once it returns,
    // dropping it makes the fanout receiver hit `None` and exit cleanly.
    cleanup(fanout.await, "wait for the output fan-out task");

    StreamedRun { result, senders }
}

/// The most of one captured stream a run forwards: what the dialog keeps
/// (`createGitOutputStore`'s cap), so a huge diffstat is not shipped to be
/// thrown away.
const MAX_CAPTURED_BYTES: usize = 100 * 1024;

/// Forward one chunk of a run's output; empty chunks are dropped so a
/// command that printed nothing adds no blank line to the pane.
pub(super) fn emit_output(tx: &OutputTx, stream: &str, text: impl Into<String>) {
    let text = text.into();
    if !text.is_empty() {
        tx.send((stream.into(), text)).ignore_closed();
    }
}

/// Echo the command a run is about to execute, from the argv it executes.
pub(super) fn emit_command(tx: &OutputTx, args: &[&str]) {
    emit_output(tx, "stdout", format!("$ git {}\n", args.join(" ")));
}

/// Forward what a captured (non-PTY) git command printed, once it exited.
/// Only the end of a stream beyond [`MAX_CAPTURED_BYTES`] is kept.
pub(super) fn emit_captured(tx: &OutputTx, output: &std::process::Output) {
    for (stream, bytes) in [("stdout", &output.stdout), ("stderr", &output.stderr)] {
        emit_output(
            tx,
            stream,
            tail(&String::from_utf8_lossy(bytes), MAX_CAPTURED_BYTES),
        );
    }
}

fn tail(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// Drain the chunk channel and broadcast each chunk as `<op>.output`.
async fn fanout_chunks(
    senders: Vec<mpsc::UnboundedSender<Message>>,
    feature_id: i64,
    op: GitStreamOp,
    mut rx: mpsc::UnboundedReceiver<(String, String)>,
) {
    let action = op.output_action();
    while let Some((stream, text)) = rx.recv().await {
        let env = WsEnvelope::new(
            "git",
            action,
            serde_json::json!({
                "feature_id": feature_id,
                "stream": stream,
                // Raw PTY chunk — `\n`, `\r`, partial lines, ANSI escapes.
                // Frontend appends verbatim to the per-feature buffer.
                "text": text,
            }),
        );
        GitWatcherRegistry::broadcast_to_senders(&senders, &env);
    }
}

/// Broadcast `<op>.complete` carrying success + optional error to the
/// senders the caller used for the run. Kept separate from
/// [`stream_git_run`] because callers sometimes mutate the error
/// (push appends an ssh diagnostic) before broadcasting.
pub(super) fn broadcast_complete(
    senders: &[mpsc::UnboundedSender<Message>],
    feature_id: i64,
    op: GitStreamOp,
    success: bool,
    error: &Option<String>,
) {
    let env = WsEnvelope::new(
        "git",
        op.complete_action(),
        serde_json::json!({
            "feature_id": feature_id,
            "success": success,
            "error": error,
        }),
    );
    GitWatcherRegistry::broadcast_to_senders(senders, &env);
}

/// Operation tag — keeps action strings as `&'static str`s so the WS
/// payload allocates nothing extra and grep finds every site that emits
/// a given action.
#[derive(Clone, Copy)]
pub(super) enum GitStreamOp {
    Commit,
    Push,
    Merge,
    Update,
}

impl GitStreamOp {
    fn start_action(self) -> &'static str {
        match self {
            Self::Commit => "commit.start",
            Self::Push => "push.start",
            Self::Merge => "merge.start",
            Self::Update => "update.start",
        }
    }
    fn output_action(self) -> &'static str {
        match self {
            Self::Commit => "commit.output",
            Self::Push => "push.output",
            Self::Merge => "merge.output",
            Self::Update => "update.output",
        }
    }
    fn complete_action(self) -> &'static str {
        match self {
            Self::Commit => "commit.complete",
            Self::Push => "push.complete",
            Self::Merge => "merge.complete",
            Self::Update => "update.complete",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::tail;

    #[test]
    fn tail_keeps_the_end_on_a_char_boundary() {
        assert_eq!(tail("short", 10), "short");
        assert_eq!(tail("abcdef", 3), "def");
        // `é` is two bytes: a cut inside it moves forward to the next char.
        assert_eq!(tail("aéb", 2), "b");
    }
}
