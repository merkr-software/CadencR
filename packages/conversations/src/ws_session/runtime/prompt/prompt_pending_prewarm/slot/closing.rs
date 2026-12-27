//! Closing a warm slot, and counting the closes still under way: a quit waits
//! for them, since the warm runtime's process outlives its slot until closed.

use std::future::Future;
use std::sync::atomic::Ordering;
use std::sync::LazyLock;

use tokio::sync::watch;
use tracing::{info, warn};

use super::{WarmRuntime, WarmSlot};
use cadencr_projects::workflow::worktree::discard_provisional;

/// Runtimes being closed, from the moment their close is asked.
static CLOSING: LazyLock<watch::Sender<usize>> = LazyLock::new(|| watch::Sender::new(0));

/// One close under way, counted until dropped (even by a panic).
struct Closing;

impl Closing {
    fn start() -> Self {
        CLOSING.send_modify(|count| *count += 1);
        Self
    }
}

impl Drop for Closing {
    fn drop(&mut self) {
        CLOSING.send_modify(|count| *count -= 1);
    }
}

/// Wait until no runtime is being closed.
pub(super) async fn closed_all() {
    let mut closing = CLOSING.subscribe();
    // The sender is static: it is never dropped.
    if closing.wait_for(|count| *count == 0).await.is_err() {
        warn!("lost track of the prewarmed runtimes being closed");
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Leave {
    Nothing,
    Worktree,
}

/// Close `slot`'s runtime, waiting for one still starting, then (unless
/// `leave` keeps it) its unused worktree. Counted from this call on, so a
/// close spawned in the background is never missed by [`closed_all`].
pub(super) fn close(
    slot: WarmSlot,
    reason: &'static str,
    leave: Leave,
) -> impl Future<Output = ()> {
    let closing = Closing::start();
    async move {
        let db_session_id = slot.db_session_id;
        slot.closed.store(true, Ordering::Release);
        let mut runtime = slot.runtime.lock().await;
        if let WarmRuntime::Ready(mut warm) = std::mem::replace(&mut *runtime, WarmRuntime::Gone) {
            info!(db_session_id, reason, "closing the prewarmed runtime");
            if let Err(error) = warm.session.close().await {
                warn!(db_session_id, %error, "closing the prewarmed runtime failed");
            }
        }
        drop(runtime);
        drop(closing);
        // Only once its runtime is gone: nothing writes in it any more.
        let made = slot.worktree.lock().await.take();
        if let (Some(made), Leave::Nothing) = (made, leave) {
            report_discard(slot.feature_id, discard_provisional(made).await);
        }
    }
}

pub(super) fn report_discard(feature_id: i64, discarded: Result<bool, String>) {
    match discarded {
        Ok(true) => info!(feature_id, "removed the unused provisional worktree"),
        Ok(false) => info!(feature_id, "kept the provisional worktree: it changed"),
        Err(error) => warn!(feature_id, %error, "could not remove the provisional worktree"),
    }
}
