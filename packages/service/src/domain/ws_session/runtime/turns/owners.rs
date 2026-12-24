//! What the registry knows of the runtime cells behind live turns: how many
//! turns run (the load this machine advertises), the cell of one, and the
//! agent processes they hold.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::{timeout_at, Instant};

use super::super::state::{QueryState, SdkSessions};
use super::ActiveTurnRegistry;

/// How long [`ActiveTurnRegistry::agent_process_owners`] waits in all for
/// runtimes that are busy.
const BUSY_WAIT: Duration = Duration::from_millis(200);

impl ActiveTurnRegistry {
    /// How many conversations have a turn running now: a live runtime cell
    /// whose current turn has not ended. The load this machine advertises.
    pub(crate) async fn running_turns(&self) -> usize {
        self.turns
            .lock()
            .await
            .values()
            .filter(|turn| !turn.state.ended() && turn.owner.strong_count() > 0)
            .count()
    }

    /// Resolve the runtime cell for a live logical turn. The service registry
    /// keeps it alive independently of connected clients.
    pub(crate) async fn owner_sessions(&self, db_session_id: i64) -> Option<SdkSessions> {
        let mut turns = self.turns.lock().await;
        let entry = turns.get(&db_session_id)?;
        match entry.owner.upgrade() {
            Some(arc) => Some(arc),
            None => {
                turns.remove(&db_session_id);
                None
            }
        }
    }

    pub(crate) async fn requires_prompt_queue(&self, session_id: i64) -> bool {
        let Some(owner) = self.owner_sessions(session_id).await else {
            return false;
        };
        let query = {
            let sessions = owner.lock().await;
            let Some(handle) = sessions.get(&session_id) else {
                return false;
            };
            if handle
                .manual_compact_spawn_pending
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                return true;
            }
            let QueryState::Active { query, .. } = &handle.state else {
                return false;
            };
            query.clone()
        };
        let runtime = query.read().await;
        runtime.requires_prompt_queue()
    }

    /// Pid of every live agent process, keyed to the feature it serves.
    ///
    /// Read straight from the authoritative runtime cells rather than from
    /// a registration side-table, so a runtime respawned mid-session (model
    /// change, resume, compaction) is always reported under its current pid. A
    /// busy map or runtime gets a moment to finish, or its agent would drop out
    /// of one reading; one still busy after that is skipped, since the callers
    /// poll.
    pub(crate) async fn agent_process_owners(&self) -> HashMap<i32, i64> {
        let owners = self.live_owners().await;
        let deadline = Instant::now() + BUSY_WAIT;
        // Gathered first: a runtime is not waited for with its map locked.
        let mut runtimes = Vec::new();
        for sessions in owners {
            let Ok(sessions) = timeout_at(deadline, sessions.lock()).await else {
                continue;
            };
            runtimes.extend(sessions.values().filter_map(|handle| match &handle.state {
                QueryState::Active { query, .. } => Some((query.clone(), handle.feature_id)),
                _ => None,
            }));
        }
        let mut pids = HashMap::new();
        for (query, feature_id) in runtimes {
            let Ok(runtime) = timeout_at(deadline, query.read()).await else {
                continue;
            };
            if let Some(pid) = runtime.pid() {
                pids.insert(pid as i32, feature_id);
            }
        }
        pids
    }

    /// The distinct service runtime cells still reachable from the registry.
    /// Collected under the registry lock and returned before any of them is
    /// locked, since handlers can hold a cell while updating logical turns.
    async fn live_owners(&self) -> Vec<SdkSessions> {
        let mut turns = self.turns.lock().await;
        turns.retain(|_, turn| turn.owner.strong_count() > 0);
        let mut seen = Vec::new();
        let mut owners = Vec::new();
        for turn in turns.values() {
            let Some(owner) = turn.owner.upgrade() else {
                continue;
            };
            let key = Arc::as_ptr(&owner) as usize;
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            owners.push(owner);
        }
        owners
    }

    /// Drop every entry for a released runtime cell.
    #[cfg(test)]
    pub(crate) async fn remove_owned_by(&self, owner: &SdkSessions) {
        // Compare by address-as-`usize` rather than holding a raw pointer
        // across the lock `.await` (a raw pointer is `!Send`, which would
        // poison the whole connection future).
        let target = Arc::as_ptr(owner) as usize;
        let mut turns = self.turns.lock().await;
        turns.retain(|_, t| match t.owner.upgrade() {
            Some(arc) => Arc::as_ptr(&arc) as usize != target,
            None => false,
        });
    }
}
