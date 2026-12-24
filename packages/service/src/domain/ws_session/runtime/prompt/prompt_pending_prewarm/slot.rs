//! The single prewarmed runtime: at most one conversation is warm at a time,
//! for [`WARM_TTL`] at most. It is closed when replaced or expired, and its
//! unused provisional worktree removed; at a stop the worktree stays, for the
//! next start to remove (see `worktree::sweep_provisional_markers`).
//!
//! A conversation claims the slot before its worktree is made, so a first
//! prompt sent meanwhile waits for that worktree and runtime instead of
//! making its own; a prompt that began before the claim keeps the slot away.
//!
//! Nothing is claimed while a quit holds the launch admission, and the quit
//! waits for every warm runtime to close (see [`close_all`]).

mod closing;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::OwnedMutexGuard;
use tracing::{info, warn};

use self::closing::{close, report_discard, Leave};
use super::late_permission::LatePermissionHandler;
use crate::domain::agents::adapter::{AgentRuntimeSession, RuntimeSpawnConfig};
use crate::domain::agents::providers::ProviderAdapterHandle;
use crate::domain::workflow::worktree::{self, discard_provisional, ProvisionalWorktree};

/// How long a warm runtime waits for its first prompt.
const WARM_TTL: Duration = Duration::from_secs(3 * 60);
/// How long a prompt waits for a worktree or runtime still being made before
/// making its own: a stuck start must not hold it longer.
const START_WAIT: Duration = Duration::from_secs(10);
/// Conversations whose first prompt began, newest last: never prewarmed after.
const PROMPTED_KEPT: usize = 32;

enum WarmRuntime {
    Starting,
    Ready(Warm),
    Gone,
}

/// A started runtime and what it was started with.
pub(super) struct Warm {
    pub session: Box<dyn AgentRuntimeSession>,
    pub fingerprint: String,
    pub permission: Arc<LatePermissionHandler>,
    /// The folder it runs in and its `worktree::head_state` at start, when no
    /// provisional worktree pins that state.
    pub source: Option<(PathBuf, String)>,
}

/// What the warm runtime was started with, besides its session.
pub(super) struct Readiness {
    pub fingerprint: String,
    pub permission: Arc<LatePermissionHandler>,
    pub source: Option<(PathBuf, String)>,
}

struct WarmSlot {
    generation: u64,
    db_session_id: i64,
    feature_id: i64,
    /// Set once closing: a runtime not started yet is not started at all.
    closed: Arc<AtomicBool>,
    /// Locked by the preparing task until the runtime is started (or not).
    runtime: Arc<tokio::sync::Mutex<WarmRuntime>>,
    /// Locked by the preparing task until the worktree is made (or not); the
    /// first prompt takes it from here to record it.
    worktree: Arc<tokio::sync::Mutex<Option<ProvisionalWorktree>>>,
}

struct Slot {
    warm: Option<WarmSlot>,
    prompted: VecDeque<i64>,
}

static SLOT: Mutex<Slot> = Mutex::new(Slot {
    warm: None,
    prompted: VecDeque::new(),
});
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn lock_slot() -> std::sync::MutexGuard<'static, Slot> {
    SLOT.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Whether `db_session_id` is the warm (or warming) conversation.
pub(super) fn holds(db_session_id: i64) -> bool {
    lock_slot()
        .warm
        .as_ref()
        .is_some_and(|slot| slot.db_session_id == db_session_id)
}

/// `db_session_id`'s first prompt began: a prewarm not claimed yet never will.
pub(super) fn first_prompt_started(db_session_id: i64) {
    let mut slot = lock_slot();
    if slot.prompted.len() == PROMPTED_KEPT {
        slot.prompted.pop_front();
    }
    slot.prompted.push_back(db_session_id);
}

/// The slot, claimed by a conversation being prewarmed.
pub(super) struct Claim {
    generation: u64,
    db_session_id: i64,
    closed: Arc<AtomicBool>,
    runtime: OwnedMutexGuard<WarmRuntime>,
    worktree: Option<OwnedMutexGuard<Option<ProvisionalWorktree>>>,
}

/// Claim the slot for `db_session_id`, closing any other warm runtime; `None`
/// when it is already warm, its first prompt began or `admitted` says a quit
/// is under way. Asked under the slot's lock, so a quit that begins after it
/// finds this claim in the slot and closes it.
pub(super) fn claim(
    db_session_id: i64,
    feature_id: i64,
    admitted: impl FnOnce() -> bool,
) -> Option<Claim> {
    let generation = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let runtime = Arc::new(tokio::sync::Mutex::new(WarmRuntime::Starting));
    let worktree = Arc::new(tokio::sync::Mutex::new(None));
    let claim = Claim {
        generation,
        db_session_id,
        closed: Arc::default(),
        runtime: Arc::clone(&runtime).try_lock_owned().ok()?,
        worktree: Some(Arc::clone(&worktree).try_lock_owned().ok()?),
    };
    let mut slot = lock_slot();
    let warm = slot.warm.as_ref();
    if slot.prompted.contains(&db_session_id)
        || warm.is_some_and(|warm| warm.db_session_id == db_session_id)
        || !admitted()
    {
        return None;
    }
    let replaced = slot.warm.replace(WarmSlot {
        generation,
        db_session_id,
        feature_id,
        closed: Arc::clone(&claim.closed),
        runtime,
        worktree,
    });
    drop(slot);
    if let Some(replaced) = replaced {
        tokio::spawn(close(
            replaced,
            "replaced by a newer conversation",
            Leave::Nothing,
        ));
    }
    Some(claim)
}

impl Claim {
    /// The worktree is made (or none is): a first prompt waiting for it goes on.
    pub(super) fn worktree_ready(&mut self, made: Option<ProvisionalWorktree>) {
        if let Some(mut worktree) = self.worktree.take() {
            *worktree = made;
        }
    }

    /// Preparing failed: free the slot.
    pub(super) fn abandon(mut self) {
        self.worktree_ready(None);
        *self.runtime = WarmRuntime::Gone;
        take_where(|slot| slot.generation == self.generation);
    }

    /// Start `config` idle with `readiness` (releasing the worktree if not
    /// done yet), unless the slot was closed meanwhile; it then waits
    /// [`WARM_TTL`] for its first prompt.
    pub(super) fn start(
        mut self,
        adapter: ProviderAdapterHandle,
        config: RuntimeSpawnConfig,
        readiness: Readiness,
    ) {
        self.worktree_ready(None);
        if self.closed.load(Ordering::Acquire) {
            *self.runtime = WarmRuntime::Gone;
            return;
        }
        let Claim {
            generation,
            db_session_id,
            runtime: mut starting,
            ..
        } = self;
        tokio::spawn(async move {
            *starting = match adapter.prewarm(config).await {
                Some(Ok(session)) => {
                    info!(
                        db_session_id,
                        "prewarmed runtime ready for the first prompt"
                    );
                    WarmRuntime::Ready(Warm {
                        session,
                        fingerprint: readiness.fingerprint,
                        permission: readiness.permission,
                        source: readiness.source,
                    })
                }
                Some(Err(error)) => {
                    // The first prompt spawns normally and reports its own error.
                    warn!(db_session_id, %error, "prewarming the runtime failed");
                    WarmRuntime::Gone
                }
                None => WarmRuntime::Gone,
            };
            drop(starting);
            tokio::time::sleep(WARM_TTL).await;
            if let Some(expired) = take_where(|slot| slot.generation == generation) {
                close(expired, "no prompt within its time to live", Leave::Nothing).await;
            }
        });
    }

    #[cfg(test)]
    pub(super) fn ready(mut self, warm: Warm) {
        self.worktree_ready(None);
        *self.runtime = WarmRuntime::Ready(warm);
    }
}

/// The warm runtime of `db_session_id`, once started, when its fingerprint is
/// `fingerprint` and the folder it runs in did not move to another commit or
/// branch. Any other warm runtime of that conversation is closed.
pub(super) async fn take(db_session_id: i64, fingerprint: &str) -> Option<Warm> {
    let slot = take_where(|slot| slot.db_session_id == db_session_id)?;
    // A worktree made (or being made) for it and not recorded: the prompt runs
    // elsewhere, so it never waits for this runtime to start.
    let unrecorded_worktree = slot
        .worktree
        .try_lock()
        .map_or(true, |worktree| worktree.is_some());
    if unrecorded_worktree {
        let reason = "its worktree was not recorded";
        info!(
            db_session_id,
            reason, "prewarmed runtime not adopted; spawning anew"
        );
        tokio::spawn(close(slot, reason, Leave::Nothing));
        return None;
    }
    let Ok(mut runtime) =
        tokio::time::timeout(START_WAIT, Arc::clone(&slot.runtime).lock_owned()).await
    else {
        warn!(
            db_session_id,
            "prewarmed runtime still starting; spawning anew"
        );
        tokio::spawn(close(slot, "too slow to start", Leave::Nothing));
        return None;
    };
    let refusal = match &*runtime {
        WarmRuntime::Ready(warm) if warm.fingerprint != fingerprint => {
            Some("spawn settings changed since the prewarm")
        }
        WarmRuntime::Ready(Warm {
            source: Some((dir, state)),
            ..
        }) => match worktree::head_state_is(dir, state).await {
            Ok(true) => None,
            Ok(false) => Some("the project moved to another commit or branch"),
            Err(error) => {
                warn!(db_session_id, %error, "could not check the prewarmed runtime's folder");
                Some("its folder could not be checked")
            }
        },
        WarmRuntime::Ready(_) => None,
        WarmRuntime::Starting | WarmRuntime::Gone => Some("it did not start"),
    };
    if let Some(reason) = refusal {
        info!(
            db_session_id,
            reason, "prewarmed runtime not adopted; spawning anew"
        );
        drop(runtime);
        tokio::spawn(close(slot, reason, Leave::Nothing));
        return None;
    }
    match std::mem::replace(&mut *runtime, WarmRuntime::Gone) {
        WarmRuntime::Ready(warm) => Some(warm),
        WarmRuntime::Starting | WarmRuntime::Gone => None,
    }
}

/// The provisional worktree prewarmed for `feature_id`, once made, for its
/// first prompt to record; the warm runtime stays, for that prompt to adopt.
/// A worktree removed since, or forked from where the project no longer is,
/// goes with the slot.
pub(super) async fn take_worktree(feature_id: i64) -> Option<ProvisionalWorktree> {
    let (generation, cell) = {
        let slot = lock_slot();
        let warm = slot
            .warm
            .as_ref()
            .filter(|warm| warm.feature_id == feature_id)?;
        (warm.generation, Arc::clone(&warm.worktree))
    };
    let Ok(mut made) = tokio::time::timeout(START_WAIT, cell.lock_owned()).await else {
        warn!(
            feature_id,
            "prewarmed worktree still being made; making another"
        );
        return None;
    };
    let current = match made.as_ref()?.still_current().await {
        Ok(current) => current,
        Err(error) => {
            warn!(feature_id, %error, "could not check the prewarmed worktree");
            false
        }
    };
    if current {
        return made.take();
    }
    drop(made);
    if let Some(stale) = take_where(|slot| slot.generation == generation) {
        tokio::spawn(close(
            stale,
            "its worktree was removed or the project moved on",
            Leave::Nothing,
        ));
    }
    None
}

/// A worktree taken with [`take_worktree`] that could not be recorded: removed
/// in the background once its conversation's warm runtime (running in it) is
/// closed, so the prompt reports its error without waiting on either.
pub(super) fn give_back(made: ProvisionalWorktree) {
    let feature_id = made.feature_id();
    let Some(slot) = take_where(|slot| slot.feature_id == feature_id) else {
        tokio::spawn(async move {
            report_discard(feature_id, discard_provisional(made).await);
        });
        return;
    };
    let worktree = Arc::clone(&slot.worktree);
    let closing = close(slot, "its worktree could not be recorded", Leave::Nothing);
    tokio::spawn(async move {
        *worktree.lock().await = Some(made);
        closing.await;
    });
}

/// Close `db_session_id`'s warm runtime: its first prompt will not adopt it.
pub(super) fn release(db_session_id: i64) {
    if let Some(slot) = take_where(|slot| slot.db_session_id == db_session_id) {
        tokio::spawn(close(
            slot,
            "its first prompt starts its own",
            Leave::Nothing,
        ));
    }
}

/// Close the warm runtime of a deleted conversation, and remove the worktree
/// made ahead for it: nothing will adopt them.
pub(super) fn release_feature(feature_id: i64) {
    if let Some(slot) = take_where(|slot| slot.feature_id == feature_id) {
        tokio::spawn(close(slot, "its conversation was deleted", Leave::Nothing));
    }
}

/// Close the warm runtime, waiting for one still starting and for those
/// closing in the background: the service is quitting or stopping. Its
/// worktree is left for the next start to remove, so this does not wait on Git.
pub(super) async fn close_all() {
    if let Some(warm) = take_where(|_| true) {
        close(warm, "the service is stopping", Leave::Worktree).await;
    }
    closing::closed_all().await;
}

fn take_where(matches: impl FnOnce(&WarmSlot) -> bool) -> Option<WarmSlot> {
    let mut slot = lock_slot();
    if slot.warm.as_ref().is_some_and(matches) {
        slot.warm.take()
    } else {
        None
    }
}

#[cfg(test)]
/// The slot is process-wide: tests that fill it take turns, with ids no other
/// test uses.
pub(crate) static TEST_TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use super::{
        claim, close_all, first_prompt_started, holds, release_feature, take, take_worktree, Warm,
        TEST_TURN as TURN,
    };
    use crate::domain::agents::adapter::{
        AgentRuntimeSession, RuntimeError, RuntimeMessageRx, RuntimePermissionMode,
    };

    /// Closing takes the given time, then marks it closed.
    struct IdleRuntime(Arc<AtomicBool>, Duration);
    #[async_trait::async_trait]
    impl AgentRuntimeSession for IdleRuntime {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            tokio::sync::mpsc::channel(1).1
        }
        async fn session_id(&self) -> Option<String> {
            None
        }
        async fn stream_input(&self, _: serde_json::Value) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn close(&mut self) -> Result<(), RuntimeError> {
            tokio::time::sleep(self.1).await;
            self.0.store(true, Ordering::Release);
            Ok(())
        }
        async fn set_model(&self, _: &str) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn set_permission_mode(&self, _: RuntimePermissionMode) -> Result<(), RuntimeError> {
            Ok(())
        }
        fn pid(&self) -> Option<u32> {
            None
        }
    }

    fn warm() -> Warm {
        warm_tracked(Duration::ZERO).0
    }

    /// A warm runtime whose close takes `closing`, and whether it closed.
    fn warm_tracked(closing: Duration) -> (Warm, Arc<AtomicBool>) {
        let closed = Arc::new(AtomicBool::new(false));
        let warm = Warm {
            session: Box::new(IdleRuntime(Arc::clone(&closed), closing)),
            fingerprint: "model=opus".to_string(),
            permission: Arc::default(),
            source: None,
        };
        (warm, closed)
    }

    #[tokio::test]
    async fn a_prompt_that_began_keeps_the_prewarm_away() {
        let _turn = TURN.lock().await;
        first_prompt_started(900_001);
        assert!(claim(900_001, 900_001, || true).is_none());
        let claimed = claim(900_002, 900_002, || true).expect("a conversation not prompted yet");
        assert!(holds(900_002));
        assert!(
            claim(900_002, 900_002, || true).is_none(),
            "already warming"
        );
        claimed.abandon();
        assert!(!holds(900_002));
    }

    #[tokio::test]
    async fn a_deleted_conversation_frees_its_prewarm_at_once() {
        let _turn = TURN.lock().await;
        let claimed = claim(900_011, 910_011, || true).unwrap();
        let (warm, closed) = warm_tracked(Duration::ZERO);
        claimed.ready(warm);
        release_feature(910_012);
        assert!(holds(900_011), "another conversation was deleted");
        release_feature(910_011);
        assert!(!holds(900_011));
        tokio::time::timeout(Duration::from_secs(1), async {
            while !closed.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("its runtime is closed");
    }

    /// A first prompt sent while its worktree is being made waits for it
    /// rather than making a second one.
    #[tokio::test]
    async fn a_prompt_waits_for_the_worktree_being_made() {
        let _turn = TURN.lock().await;
        let mut claimed = claim(900_003, 900_003, || true).unwrap();
        let waiting = tokio::spawn(take_worktree(900_003));
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiting.is_finished(), "the prompt waits while it is made");
        claimed.worktree_ready(None);
        assert!(waiting.await.unwrap().is_none());
        claimed.abandon();
    }

    #[tokio::test]
    async fn only_a_runtime_started_with_the_same_inputs_is_adopted() {
        let _turn = TURN.lock().await;
        claim(900_004, 900_004, || true).unwrap().ready(warm());
        assert!(take(900_004, "model=haiku").await.is_none());
        assert!(!holds(900_004), "the mismatched runtime is closed");

        claim(900_005, 900_005, || true).unwrap().ready(warm());
        let adopted = take(900_005, "model=opus").await.expect("same inputs");
        assert_eq!(adopted.fingerprint, "model=opus");
        assert!(!holds(900_005));
    }

    /// A first prompt that did not record the worktree made for it runs
    /// elsewhere: it never waits for the runtime still starting there.
    #[tokio::test]
    async fn a_prompt_placed_elsewhere_never_waits_for_the_runtime() {
        let _turn = TURN.lock().await;
        let claimed = claim(900_006, 900_006, || true).unwrap();
        let taken = tokio::time::timeout(Duration::from_secs(1), take(900_006, "model=opus"))
            .await
            .expect("no wait for the runtime");
        assert!(taken.is_none());
        assert!(!holds(900_006));
        claimed.abandon();
    }

    /// A quit closes every warm runtime before it checks that their processes
    /// stopped: the one still starting, and one a newer conversation replaced,
    /// still closing in the background. No prewarm starts meanwhile.
    #[tokio::test]
    async fn a_quit_closes_every_warm_runtime_and_keeps_new_ones_away() {
        let _turn = TURN.lock().await;
        let (replaced, replaced_closed) = warm_tracked(Duration::from_millis(300));
        claim(900_007, 900_007, || true).unwrap().ready(replaced);
        // Claimed and not ready: its runtime is still starting.
        let starting = claim(900_008, 900_008, || true).unwrap();

        let quit = tokio::spawn(close_all());
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !quit.is_finished(),
            "it waits for the runtime still starting"
        );
        assert!(
            claim(900_009, 900_009, || false).is_none(),
            "no prewarm while quitting"
        );

        let (started, started_closed) = warm_tracked(Duration::ZERO);
        starting.ready(started);
        tokio::time::timeout(Duration::from_secs(1), quit)
            .await
            .expect("the quit goes on once it started")
            .unwrap();
        assert!(replaced_closed.load(Ordering::Acquire));
        assert!(started_closed.load(Ordering::Acquire));
        assert!(!holds(900_008));
    }
}
