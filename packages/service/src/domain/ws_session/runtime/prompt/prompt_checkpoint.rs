//! Shared pre-turn checkpoint capture for the first-turn and follow-up prompt
//! handlers.
//!
//! The worktree snapshot is a deliberate *pre-turn barrier* (see
//! [`crate::domain::checkpoints::capture_pre_turn`]): it must finish before the
//! agent can edit, so the checkpoint captures the pre-edit tree. A runtime that
//! holds its tools ([`RuntimeToolBarrier`]) takes the prompt at once and runs
//! no tool until the snapshot is taken; any other gets the prompt after it (see
//! [`capture_before_tools`]). It is best-effort and time-bounded, so it never
//! hangs a turn. Checkpoints are provider-neutral — every provider gets them,
//! since code rewind is not Claude-specific.

use std::future::Future;
use std::path::Path;
use std::sync::Arc;

use crate::domain::agents::adapter::RuntimeToolBarrier;

use super::prompt_followup::FollowupPromptContext;
use super::prompt_pending::PendingPromptContext;

/// Run `capture` before the agent's first tool: alongside the prompt's
/// delivery, behind a tool hold, when the runtime holds its tools (`barrier`);
/// else now, before the prompt goes in. Call it right before the delivery.
pub(in crate::domain::ws_session) async fn capture_before_tools(
    barrier: Option<Arc<RuntimeToolBarrier>>,
    capture: impl Future<Output = ()> + Send + 'static,
) {
    match barrier {
        Some(barrier) => {
            let hold = barrier.hold();
            tokio::spawn(async move {
                capture.await;
                drop(hold);
            });
        }
        None => capture.await,
    }
}

/// First-turn capture: the worktree cwd is already provisioned + re-resolved on
/// the context, so snapshot it directly.
pub(in crate::domain::ws_session) fn capture_pre_turn_pending(
    context: &PendingPromptContext,
    message_id: Option<i64>,
) -> impl Future<Output = ()> + Send + 'static {
    let pool = context.app_state.write_pool.clone();
    let cwd = context.config.cwd.clone();
    let feature_id = context.feature_id;
    async move {
        let Some(message_id) = message_id else {
            return;
        };
        crate::domain::checkpoints::capture_pre_turn(&pool, &cwd, feature_id, message_id).await;
    }
}

/// Follow-up capture: resolve the cwd from the DB (the follow-up context carries
/// none) — the worktree when one exists, else the project folder — so a
/// non-worktree feature still gets a per-turn checkpoint for rewind.
pub(in crate::domain::ws_session) fn capture_pre_turn_followup(
    context: &FollowupPromptContext,
    message_id: Option<i64>,
) -> impl Future<Output = ()> + Send + 'static {
    let pool = context.app_state.write_pool.clone();
    let feature_id = context.feature_id;
    async move {
        let Some(message_id) = message_id else {
            return;
        };
        let path = match crate::domain::workflow::worktree::resolve_feature_cwd(&pool, feature_id)
            .await
        {
            Ok(path) => path,
            Err(error) => {
                tracing::warn!(feature_id, message_id, %error, "pre-turn checkpoint skipped: the conversation's folder is unknown (code rewind unavailable for this message)");
                return;
            }
        };
        if path.trim().is_empty() {
            return;
        }
        crate::domain::checkpoints::capture_pre_turn(
            &pool,
            Path::new(&path),
            feature_id,
            message_id,
        )
        .await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use super::capture_before_tools;
    use crate::domain::agents::adapter::RuntimeToolBarrier;

    /// A runtime that holds its tools gets the prompt before the capture ends,
    /// and its tools wait for it; any other waits for the capture itself.
    #[tokio::test]
    async fn tools_never_run_before_the_capture() {
        let barrier = Arc::new(RuntimeToolBarrier::default());
        let captured = Arc::new(AtomicBool::new(false));
        let (release, released) = tokio::sync::oneshot::channel::<()>();
        let capture = {
            let captured = Arc::clone(&captured);
            async move {
                released.await.unwrap();
                captured.store(true, Ordering::SeqCst);
            }
        };
        tokio::time::timeout(
            Duration::from_secs(1),
            capture_before_tools(Some(Arc::clone(&barrier)), capture),
        )
        .await
        .expect("the delivery does not wait for the capture");
        let tool = tokio::spawn({
            let (barrier, captured) = (Arc::clone(&barrier), Arc::clone(&captured));
            async move {
                barrier.wait_open().await;
                captured.load(Ordering::SeqCst)
            }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!tool.is_finished(), "the tool waits for the capture");
        release.send(()).unwrap();
        assert!(tool.await.unwrap(), "the tool ran after the capture");

        let captured = Arc::new(AtomicBool::new(false));
        capture_before_tools(None, {
            let captured = Arc::clone(&captured);
            async move { captured.store(true, Ordering::SeqCst) }
        })
        .await;
        assert!(captured.load(Ordering::SeqCst));
    }
}
