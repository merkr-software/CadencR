//! Process-wide view of which live runtimes are held by pending work.
//!
//! The [`RuntimeHold`] is fed by the runtime's stream reader, but the prompt
//! path (another task, possibly another connection) must also know about it
//! before it respawns the runtime for a model/effort/profile change. Entries
//! are keyed by session and pinned to the exact runtime instance (a `Weak`),
//! so a superseded runtime's reader can never answer for its replacement.
//! Mirrors the static registry in [`crate::domain::ws_session::stream_readers`].
//! Conforms to `.claude/rules/inline-rust-tests.md`.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};

use crate::domain::agents::adapter::{
    RuntimeEvent, RuntimeSessionHandle, RuntimeSessionWeakHandle,
};
use crate::domain::mcp::control::reply_wait::TurnReplies;
use cadencr_turn_api::{engine, RuntimeHold};
use tokio::time::Instant;

#[derive(Debug)]
pub(super) struct DeferredReply {
    pub(super) replies: TurnReplies,
    pub(super) generation: Option<u64>,
    pub(super) deadline: Instant,
}

/// Keep the reply and the engine's hold under the same lock. Stopping clears
/// both atomically without exposing delivery or persistence to the engine.
#[derive(Debug)]
pub(super) struct HeldRuntime {
    pub(super) work: Box<dyn RuntimeHold>,
    pub(super) deferred_reply: Option<DeferredReply>,
    /// Freeze writes and reply timeouts while a durable Stop can be refused.
    pub(super) stop_pending: bool,
}

impl Default for HeldRuntime {
    fn default() -> Self {
        Self {
            work: engine().runtime_hold(),
            deferred_reply: None,
            stop_pending: false,
        }
    }
}

impl HeldRuntime {
    fn owes_resume(&self) -> bool {
        self.work.owes_resume(self.deferred_reply.is_some())
    }
}

/// A [`RuntimeHold`] shared between a stream reader and the prompt path.
#[derive(Clone, Debug, Default)]
pub(in crate::domain::ws_session) struct SharedRuntimeHold(Arc<Mutex<HeldRuntime>>);

impl SharedRuntimeHold {
    pub(super) fn lock(&self) -> MutexGuard<'_, HeldRuntime> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(in crate::domain::ws_session) fn observe(
        &self,
        event: &RuntimeEvent,
        turn_in_progress: bool,
    ) -> bool {
        self.lock().work.observe(event, turn_in_progress)
    }

    pub(in crate::domain::ws_session) fn holds_runtime(&self) -> bool {
        let hold = self.lock();
        hold.work.holds_runtime(hold.deferred_reply.is_some())
    }

    pub(in crate::domain::ws_session) fn owes_resume(&self) -> bool {
        self.lock().owes_resume()
    }

    /// What the background work record must now say, when it no longer says
    /// what `recorded` holds: the live tasks while the runtime owes the agent
    /// a resume, `None` once it does not. Nothing while a Stop can still be
    /// refused. Compared under the lock, so an unchanged record (every event
    /// of a long-running task) copies nothing.
    pub(super) fn background_work_change(
        &self,
        recorded: Option<&[String]>,
    ) -> Option<Option<Vec<String>>> {
        let hold = self.lock();
        if hold.stop_pending {
            return None;
        }
        let owed = hold.owes_resume().then(|| hold.work.live_task_labels());
        (owed != recorded).then(|| owed.map(<[String]>::to_vec))
    }
}

struct Entry {
    runtime: RuntimeSessionWeakHandle,
    hold: SharedRuntimeHold,
}

static HOLDS: LazyLock<Mutex<HashMap<i64, Entry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn holds() -> MutexGuard<'static, HashMap<i64, Entry>> {
    HOLDS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Withdraws its hold when dropped — also when the reader panics or is
/// aborted — unless a newer runtime's hold replaced it.
#[must_use]
pub(in crate::domain::ws_session) struct HoldRegistration {
    db_session_id: i64,
    hold: SharedRuntimeHold,
}

impl Drop for HoldRegistration {
    fn drop(&mut self) {
        let mut holds = holds();
        if holds
            .get(&self.db_session_id)
            .is_some_and(|entry| Arc::ptr_eq(&entry.hold.0, &self.hold.0))
        {
            holds.remove(&self.db_session_id);
        }
    }
}

/// Publish `hold` as the one for `runtime`, replacing any older runtime's.
pub(in crate::domain::ws_session) fn register(
    db_session_id: i64,
    runtime: &RuntimeSessionWeakHandle,
    hold: &SharedRuntimeHold,
) -> HoldRegistration {
    holds().insert(
        db_session_id,
        Entry {
            runtime: runtime.clone(),
            hold: hold.clone(),
        },
    );
    HoldRegistration {
        db_session_id,
        hold: hold.clone(),
    }
}

/// Whether the live `runtime` of this session still owes the agent a resume.
pub(in crate::domain::ws_session) fn runtime_is_held(
    db_session_id: i64,
    runtime: &RuntimeSessionHandle,
) -> bool {
    hold_of(db_session_id, runtime).is_some_and(|hold| hold.holds_runtime())
}

/// The hold registered for exactly this runtime instance.
fn hold_of(db_session_id: i64, runtime: &RuntimeSessionHandle) -> Option<SharedRuntimeHold> {
    holds()
        .get(&db_session_id)
        .filter(|entry| std::ptr::eq(entry.runtime.as_ptr(), Arc::as_ptr(runtime)))
        .map(|entry| entry.hold.clone())
}

/// The user stopped `runtime`'s agent: whatever the runtime still runs, a
/// restart must not resume it. Its reader forgets the conversation's record
/// on its next event or idle tick.
pub(in crate::domain::ws_session) fn stop_by_user(
    db_session_id: i64,
    runtime: &RuntimeSessionHandle,
) {
    if let Some(hold) = hold_of(db_session_id, runtime) {
        let mut held = hold.lock();
        held.work.stop_by_user();
        held.stop_pending = false;
        held.deferred_reply = None;
    }
}

/// A Stop only forbids new writes until the provider accepts or refuses it.
/// A refusal leaves the original hold and its row intact.
pub(in crate::domain::ws_session) fn hold_pending_stop(
    db_session_id: i64,
    runtime: &RuntimeSessionHandle,
) -> Option<PendingStopHold> {
    let hold = hold_of(db_session_id, runtime)?;
    hold.lock().stop_pending = true;
    Some(PendingStopHold(hold))
}

pub(in crate::domain::ws_session) struct PendingStopHold(SharedRuntimeHold);

impl Drop for PendingStopHold {
    fn drop(&mut self) {
        self.0.lock().stop_pending = false;
    }
}

/// Work can still be physically running even after Stop cancelled its resume.
pub(crate) fn sessions_holding_background_work() -> Vec<i64> {
    holds()
        .iter()
        .filter_map(|(&id, entry)| entry.hold.holds_runtime().then_some(id))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::super::QueryState;
    use super::*;
    use crate::domain::ws_session::handler::tests::support::make_active_handle;

    fn runtime() -> RuntimeSessionHandle {
        match make_active_handle(1, None).state {
            QueryState::Active { query, .. } => query,
            QueryState::Pending(_) => unreachable!("make_active_handle is active"),
        }
    }

    fn busy_hold() -> SharedRuntimeHold {
        let hold = SharedRuntimeHold::default();
        hold.observe(&RuntimeEvent::background_work_signal(1), false);
        hold
    }

    #[test]
    fn answers_only_for_the_registered_runtime_instance() {
        let live = runtime();
        let replacement = runtime();
        let hold = busy_hold();
        let registration = register(9101, &Arc::downgrade(&live), &hold);

        assert!(runtime_is_held(9101, &live));
        assert!(!runtime_is_held(9101, &replacement));
        assert!(!runtime_is_held(9102, &live));
        drop(registration);
        assert!(!runtime_is_held(9101, &live));
    }

    #[test]
    fn pending_stop_freezes_writes_until_refusal_or_acceptance() {
        let runtime = runtime();
        let hold = busy_hold();
        let _registration = register(9104, &Arc::downgrade(&runtime), &hold);

        let pending = hold_pending_stop(9104, &runtime).unwrap();
        assert_eq!(hold.background_work_change(None), None);
        drop(pending);
        assert_eq!(hold.background_work_change(None), Some(Some(Vec::new())));

        let _pending = hold_pending_stop(9104, &runtime).unwrap();
        stop_by_user(9104, &runtime);
        assert_eq!(hold.background_work_change(Some(&[])), Some(None));
        assert!(hold.holds_runtime(), "the task can still be running");
    }

    #[test]
    fn a_stale_reader_cannot_withdraw_its_replacements_hold() {
        let old_hold = busy_hold();
        let new_runtime = runtime();
        let new_hold = busy_hold();
        let stale = register(9103, &Arc::downgrade(&runtime()), &old_hold);
        let _live = register(9103, &Arc::downgrade(&new_runtime), &new_hold);

        drop(stale);

        assert!(runtime_is_held(9103, &new_runtime));
    }
}
