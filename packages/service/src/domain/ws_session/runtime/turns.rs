//! Logical-turn generations and interruption identity for service-owned runtimes.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex, Weak};

use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::domain::agents::adapter::{RuntimeSessionHandle, RuntimeSessionWeakHandle};
use crate::shared::keyed_locks::KeyedLocks;

use super::state::{SdkHandle, SdkSessions};
use cadencr_turn_api::{engine, FollowupStops, LogicalTurn};

mod owners;

/// Inner of [`SdkSessions`] (`Arc<Mutex<HashMap<i64, SdkHandle>>>`) — the
/// target a [`Weak`] points at.
type SdkSessionsInner = Mutex<HashMap<i64, SdkHandle>>;

struct ActiveTurn {
    /// Weak handle to the service registry's canonical runtime cell.
    /// Releasing an idle cell makes its logical-turn entry inert.
    owner: Weak<SdkSessionsInner>,
    state: Box<dyn LogicalTurn>,
}

type StopWatchKey = (i64, Option<u64>);
type StopWatchSet = Arc<StdMutex<HashSet<StopWatchKey>>>;

/// Maps `agent_sessions.id` to its canonical runtime cell and logical turn.
pub struct ActiveTurnRegistry {
    turns: Mutex<HashMap<i64, ActiveTurn>>,
    generation_changes: KeyedLocks<i64>,
    followup_delivery: KeyedLocks<i64>,
    prompt_queue_drain: KeyedLocks<i64>,
    stop_watches: StopWatchSet,
    followups: Box<dyn FollowupStops>,
}

impl Default for ActiveTurnRegistry {
    fn default() -> Self {
        Self {
            turns: Default::default(),
            generation_changes: Default::default(),
            followup_delivery: Default::default(),
            prompt_queue_drain: Default::default(),
            stop_watches: Default::default(),
            followups: engine().followups(),
        }
    }
}

/// Drop guard that releases an active stop-watchdog slot for `(session_id, generation)`.
pub(in crate::domain::ws_session) struct StopWatchGuard {
    watches: StopWatchSet,
    key: StopWatchKey,
}

impl Drop for StopWatchGuard {
    fn drop(&mut self) {
        self.watches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.key);
    }
}

impl ActiveTurnRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Deduplicate Stop escalation watchdogs / reconcilers per `(session, generation)`.
    pub(in crate::domain::ws_session) fn try_claim_stop_watch(
        &self,
        db_session_id: i64,
        generation: Option<u64>,
    ) -> Option<StopWatchGuard> {
        let key = (db_session_id, generation);
        let inserted = self
            .stop_watches
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(key);
        inserted.then(|| StopWatchGuard {
            watches: Arc::clone(&self.stop_watches),
            key,
        })
    }

    /// Which follow-ups a user Stop cancels (see [`FollowupStops`]).
    pub(crate) fn followups(&self) -> &dyn FollowupStops {
        self.followups.as_ref()
    }

    /// Serialize queued-prompt drain passes for the same session so two
    /// concurrent drains cannot both observe idle and claim consecutive rows.
    pub(crate) async fn lock_prompt_queue_drain(&self, db_session_id: i64) -> OwnedMutexGuard<()> {
        self.prompt_queue_drain
            .lock_for(&db_session_id)
            .await
            .lock_owned()
            .await
    }

    /// Serialize follow-up prompts for the same session in FIFO order without
    /// holding the runtime's `turn_control_guard` (so `stop_session` and sleep
    /// pause are never blocked behind a pre-turn git checkpoint).
    pub(crate) async fn lock_followup_delivery(&self, db_session_id: i64) -> OwnedMutexGuard<()> {
        self.followup_delivery
            .lock_for(&db_session_id)
            .await
            .lock_owned()
            .await
    }

    /// Tasks holding or waiting for the session's follow-up order lock.
    #[cfg(test)]
    pub(crate) async fn followup_delivery_holders(&self, db_session_id: i64) -> usize {
        Arc::strong_count(&self.followup_delivery.lock_for(&db_session_id).await) - 1
    }

    /// Record a new logical turn for `db_session_id` in its runtime cell.
    /// Called at every turn start (`mark_agent_running`); a mid-turn respawn
    /// keeps the same owner map, so it does not need to touch the registry.
    pub(crate) async fn begin_turn(&self, db_session_id: i64, owner: &SdkSessions) {
        let _generation = self.lock_turn_generation(db_session_id).await;
        let mut turns = self.turns.lock().await;
        turns
            .entry(db_session_id)
            .and_modify(|turn| {
                turn.owner = Arc::downgrade(owner);
                turn.state.advance();
            })
            .or_insert_with(|| ActiveTurn {
                owner: Arc::downgrade(owner),
                state: engine().logical_turn(),
            });
    }

    /// Keep the generation stable across a completion's status and
    /// transcript writes. Other sessions can still begin their own turns.
    pub(in crate::domain::ws_session) async fn lock_turn_generation(
        &self,
        db_session_id: i64,
    ) -> OwnedMutexGuard<()> {
        self.generation_changes
            .lock_for(&db_session_id)
            .await
            .lock_owned()
            .await
    }

    /// The current turn ended (completed, stopped, failed or paused). A stop
    /// mark of it left now came after its end: no result will consume it.
    pub(crate) async fn end_turn(&self, db_session_id: i64) {
        if let Some(turn) = self.turns.lock().await.get_mut(&db_session_id) {
            turn.state.end();
        }
    }

    /// The runtime started a turn on its own (no prompt began one): it can be
    /// stopped again.
    pub(crate) async fn resume_turn(&self, db_session_id: i64) {
        if let Some(turn) = self.turns.lock().await.get_mut(&db_session_id) {
            turn.state.resume();
        }
    }

    /// Mark the current logical turn as intentionally interrupted. Returns its
    /// generation so the caller can clear the exact marker if the control
    /// request itself fails.
    pub(crate) async fn request_interruption(
        &self,
        db_session_id: i64,
        runtime: &RuntimeSessionHandle,
    ) -> Option<u64> {
        self.turns
            .lock()
            .await
            .get_mut(&db_session_id)
            .map(|turn| turn.state.request_interruption(Arc::downgrade(runtime)))
    }

    /// Once the stopped turn `generation` ends, its stream reader delivers the
    /// next queued prompt (see [`Self::take_queue_after_stop`]).
    pub(crate) async fn queue_after_stop(&self, db_session_id: i64, generation: u64) {
        if let Some(turn) = self.turns.lock().await.get_mut(&db_session_id) {
            turn.state.queue_after_stop(generation);
        }
    }

    /// Whether the stop that ended `generation` asked for the queue to go on.
    pub(crate) async fn take_queue_after_stop(&self, db_session_id: i64, generation: u64) -> bool {
        self.turns
            .lock()
            .await
            .get_mut(&db_session_id)
            .is_some_and(|turn| turn.state.take_queue_after_stop(generation))
    }

    /// Consume the one-shot interruption marker only from the stream reader
    /// that owns the interrupted runtime. A replacement reader must never
    /// consume the older runtime's marker.
    pub(crate) async fn take_interruption(
        &self,
        db_session_id: i64,
        runtime: &RuntimeSessionWeakHandle,
    ) -> Option<u64> {
        self.turns
            .lock()
            .await
            .get_mut(&db_session_id)?
            .state
            .take_interruption(runtime)
    }

    /// A closed stream answers all outstanding Stops on this runtime.
    pub(super) async fn finish_interruptions(
        &self,
        id: i64,
        runtime: &RuntimeSessionWeakHandle,
    ) -> Option<u64> {
        self.turns
            .lock()
            .await
            .get_mut(&id)?
            .state
            .finish_interruptions(runtime)
    }

    /// Clear a marker only when it still belongs to the failed control request.
    pub(crate) async fn clear_interruption(
        &self,
        db_session_id: i64,
        generation: u64,
        runtime: &RuntimeSessionHandle,
    ) -> bool {
        self.turns
            .lock()
            .await
            .get_mut(&db_session_id)
            .is_some_and(|turn| {
                turn.state
                    .clear_interruption(generation, &Arc::downgrade(runtime))
            })
    }

    /// The newest logical turn's generation for a session.
    pub(crate) async fn current_generation(&self, db_session_id: i64) -> Option<u64> {
        self.turns
            .lock()
            .await
            .get(&db_session_id)
            .map(|turn| turn.state.generation())
    }

    /// Whether `generation` still identifies the newest prompt for a session.
    pub(crate) async fn is_current_generation(&self, db_session_id: i64, generation: u64) -> bool {
        self.current_generation(db_session_id).await == Some(generation)
    }

    /// Whether `generation` is still the current turn and has not ended yet.
    pub(crate) async fn is_running_generation(&self, db_session_id: i64, generation: u64) -> bool {
        self.turns
            .lock()
            .await
            .get(&db_session_id)
            .is_some_and(|turn| turn.state.generation() == generation && !turn.state.ended())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap as StdHashMap;

    fn empty_sessions() -> SdkSessions {
        Arc::new(Mutex::new(StdHashMap::new()))
    }

    #[tokio::test]
    async fn begin_turn_records_owner() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        reg.begin_turn(42, &owner).await;

        assert!(reg.owner_sessions(42).await.is_some());
    }

    #[tokio::test]
    async fn a_detached_completion_only_blocks_a_new_turn_in_its_own_session() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        reg.begin_turn(42, &owner).await;
        let completing = reg.lock_turn_generation(42).await;
        let new_turn = reg.begin_turn(42, &owner);
        tokio::pin!(new_turn);
        assert!(futures::poll!(new_turn.as_mut()).is_pending());

        reg.begin_turn(43, &owner).await;
        assert_eq!(reg.current_generation(42).await, Some(1));
        assert_eq!(reg.current_generation(43).await, Some(1));
        drop(completing);

        new_turn.await;
        assert_eq!(reg.current_generation(42).await, Some(2));
    }

    #[tokio::test]
    async fn interruption_survives_a_racing_new_turn_but_stays_scoped_to_the_old_one() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let runtime = runtime_session();
        reg.begin_turn(42, &owner).await;
        let interrupted = reg.request_interruption(42, &runtime).await.unwrap();

        reg.begin_turn(42, &owner).await;

        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&runtime)).await,
            Some(interrupted)
        );
        assert!(!reg.is_current_generation(42, interrupted).await);
    }

    #[tokio::test]
    async fn a_stop_of_a_turn_that_ended_is_not_carried_into_the_next() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let runtime = runtime_session();
        reg.begin_turn(42, &owner).await;
        reg.end_turn(42).await;

        assert!(reg.request_interruption(42, &runtime).await.is_some());
        reg.begin_turn(42, &owner).await;
        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&runtime)).await,
            None
        );
    }

    /// A turn the CLI opens itself after the last one ended (no prompt began
    /// it): a Stop during it is marked and its interrupted result consumes it,
    /// even after a prompt queued meanwhile began the next generation.
    #[tokio::test]
    async fn a_stop_of_a_turn_the_runtime_opened_itself_still_counts() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let runtime = runtime_session();
        reg.begin_turn(42, &owner).await;
        reg.end_turn(42).await;
        reg.resume_turn(42).await;

        let stopped = reg.request_interruption(42, &runtime).await;
        reg.begin_turn(42, &owner).await;
        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&runtime)).await,
            stopped
        );
    }

    /// The mark landed between the reader's look for one at the result and the
    /// turn's end: neither the next turn nor a later result may consume it.
    /// A turn the runtime starts on its own can be stopped again.
    #[tokio::test]
    async fn a_mark_left_by_a_turn_that_ended_is_dropped() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let runtime = runtime_session();
        reg.begin_turn(42, &owner).await;
        reg.request_interruption(42, &runtime).await.unwrap();
        reg.end_turn(42).await;
        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&runtime)).await,
            None
        );

        reg.resume_turn(42).await;
        let stopped = reg.request_interruption(42, &runtime).await;
        assert!(stopped.is_some());
        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&runtime)).await,
            stopped
        );
    }

    #[tokio::test]
    async fn replacement_runtime_cannot_consume_an_older_interruption() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let interrupted_runtime = runtime_session();
        let replacement_runtime = runtime_session();
        reg.begin_turn(42, &owner).await;
        let interrupted = reg
            .request_interruption(42, &interrupted_runtime)
            .await
            .unwrap();
        reg.begin_turn(42, &owner).await;

        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&replacement_runtime))
                .await,
            None
        );
        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&interrupted_runtime))
                .await,
            Some(interrupted)
        );
    }

    #[tokio::test]
    async fn closing_the_runtime_consumes_all_its_stops_and_reports_the_latest_once() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let runtime = runtime_session();
        for generation in 1..=2 {
            reg.begin_turn(42, &owner).await;
            assert_eq!(
                reg.request_interruption(42, &runtime).await,
                Some(generation)
            );
        }
        let weak = Arc::downgrade(&runtime);
        assert_eq!(reg.finish_interruptions(42, &weak).await, Some(2));
        assert_eq!(reg.take_interruption(42, &weak).await, None);
    }

    #[tokio::test]
    async fn failed_interrupt_clears_only_its_own_marker() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        let runtime = runtime_session();
        reg.begin_turn(42, &owner).await;
        let interrupted = reg.request_interruption(42, &runtime).await.unwrap();

        assert!(reg.clear_interruption(42, interrupted, &runtime).await);

        assert_eq!(
            reg.take_interruption(42, &Arc::downgrade(&runtime)).await,
            None
        );
    }

    #[tokio::test]
    async fn dropped_owner_makes_entry_inert() {
        let reg = ActiveTurnRegistry::new();
        let owner = empty_sessions();
        reg.begin_turn(7, &owner).await;
        drop(owner);

        assert!(reg.owner_sessions(7).await.is_none());
    }

    #[tokio::test]
    async fn remove_owned_by_drops_only_matching_entries() {
        let reg = ActiveTurnRegistry::new();
        let a = empty_sessions();
        let b = empty_sessions();
        reg.begin_turn(1, &a).await;
        reg.begin_turn(2, &b).await;

        reg.remove_owned_by(&a).await;

        assert!(reg.owner_sessions(1).await.is_none());
        assert!(reg.owner_sessions(2).await.is_some());
    }

    fn runtime_session() -> RuntimeSessionHandle {
        Arc::new(tokio::sync::RwLock::new(Box::new(
            crate::domain::agents::adapter::DummySession,
        )))
    }
}
