//! Whether a cwd's slash-command snapshot can answer a refresh without the
//! throwaway `opencode acp` probe.
//!
//! The snapshot is current while a live OpenCode session in that cwd feeds
//! it (the catalog that session pushed is the one it serves), then for
//! [`SNAPSHOT_TTL`] after the last recording or the end of the last live
//! session. Each probe starts a subprocess and the user's MCP servers.
//! On 2.x the empty session stays in the history. Reopening a conversation
//! reuses the snapshot.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use cadencr_agent_api::adapter::RuntimeSlashCommand;

use cadencr_acp::runtime::slash_command_snapshots::SlashCommandSnapshots;

static SNAPSHOTS: OnceLock<SlashCommandSnapshots> = OnceLock::new();

pub(super) fn store() -> &'static SlashCommandSnapshots {
    SNAPSHOTS.get_or_init(SlashCommandSnapshots::default)
}

/// Replace the snapshot for `cwd` with the latest ACP-advertised list.
/// Live sessions record through [`LiveCommandCatalog`].
pub(super) async fn record_snapshot(cwd: &str, commands: Vec<RuntimeSlashCommand>) {
    store().record(cwd, commands).await;
    mark_recorded(cwd);
}

/// How long a snapshot no live session feeds stays good: project-local
/// commands added meanwhile show up after it, or at once in a live session.
const SNAPSHOT_TTL: Duration = Duration::from_secs(180);

#[derive(Default)]
struct Freshness {
    recorded_at: HashMap<String, Instant>,
    live_sessions: HashMap<String, usize>,
}

impl Freshness {
    fn is_current(&self, cwd: &str, now: Instant) -> bool {
        let Some(recorded_at) = self.recorded_at.get(cwd) else {
            return false;
        };
        self.live_sessions.get(cwd).is_some_and(|count| *count > 0)
            || now.saturating_duration_since(*recorded_at) < SNAPSHOT_TTL
    }

    /// The last live session's snapshot was current up to its end, so the
    /// TTL runs from there: reopening that conversation needs no probe.
    /// Records `cwd` and forgets folders whose snapshot went stale, so the
    /// map stays as small as the set of recently used folders.
    fn record(&mut self, cwd: &str, now: Instant) {
        let live_sessions = &self.live_sessions;
        self.recorded_at.retain(|folder, recorded_at| {
            live_sessions.contains_key(folder)
                || now.saturating_duration_since(*recorded_at) < SNAPSHOT_TTL
        });
        self.recorded_at.insert(cwd.to_owned(), now);
    }

    fn release(&mut self, cwd: &str, now: Instant) {
        if let Some(count) = self.live_sessions.get_mut(cwd) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                self.live_sessions.remove(cwd);
                if let Some(recorded_at) = self.recorded_at.get_mut(cwd) {
                    *recorded_at = now;
                }
            }
        }
    }
}

static FRESHNESS: OnceLock<Mutex<Freshness>> = OnceLock::new();

fn freshness() -> MutexGuard<'static, Freshness> {
    // Plain bookkeeping: a panic elsewhere cannot leave it inconsistent.
    FRESHNESS
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn mark_recorded(cwd: &str) {
    freshness().record(cwd, Instant::now());
}

pub(super) fn is_current(cwd: &str) -> bool {
    freshness().is_current(cwd, Instant::now())
}

#[cfg(test)]
pub(super) fn reset() {
    *freshness() = Freshness::default();
}

/// Held by a live session that has pushed its catalog; released when the
/// session's hooks drop.
struct LiveCatalogLease {
    cwd: String,
}

impl LiveCatalogLease {
    fn acquire(cwd: &str) -> Self {
        *freshness().live_sessions.entry(cwd.to_owned()).or_default() += 1;
        Self {
            cwd: cwd.to_owned(),
        }
    }
}

impl Drop for LiveCatalogLease {
    fn drop(&mut self) {
        freshness().release(&self.cwd, Instant::now());
    }
}

/// A live session's mirror of its ACP catalog pushes into the per-cwd
/// snapshot, keeping that snapshot current for refreshes while it lives.
#[derive(Default)]
pub(crate) struct LiveCommandCatalog {
    lease: OnceLock<LiveCatalogLease>,
}

impl LiveCommandCatalog {
    pub(crate) async fn record(&self, cwd: &Path, commands: Vec<RuntimeSlashCommand>) {
        let cwd = cwd.to_string_lossy();
        record_snapshot(&cwd, commands).await;
        self.lease.get_or_init(|| LiveCatalogLease::acquire(&cwd));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recording_stays_current_for_the_ttl() {
        let mut state = Freshness::default();
        let now = Instant::now();
        assert!(!state.is_current("/repo", now));
        state.recorded_at.insert("/repo".into(), now);
        assert!(state.is_current("/repo", now + SNAPSHOT_TTL - Duration::from_secs(1)));
        assert!(!state.is_current("/repo", now + SNAPSHOT_TTL));
        assert!(!state.is_current("/other", now));
    }

    #[test]
    fn a_live_session_keeps_its_snapshot_current_until_it_ends() {
        let mut state = Freshness::default();
        let now = Instant::now();
        state.recorded_at.insert("/repo".into(), now);
        *state.live_sessions.entry("/repo".into()).or_default() += 2;
        let later = now + SNAPSHOT_TTL * 4;
        assert!(state.is_current("/repo", later));
        state.release("/repo", later);
        assert!(state.is_current("/repo", later));
        state.release("/repo", later);
        assert!(state.live_sessions.is_empty());
        assert!(state.is_current("/repo", later + SNAPSHOT_TTL - Duration::from_secs(1)));
        assert!(!state.is_current("/repo", later + SNAPSHOT_TTL));
    }

    #[test]
    fn recording_forgets_stale_folders_but_keeps_live_ones() {
        let mut state = Freshness::default();
        let now = Instant::now();
        state.record("/stale", now);
        state.record("/live", now);
        *state.live_sessions.entry("/live".into()).or_default() += 1;
        let later = now + SNAPSHOT_TTL;
        state.record("/new", later);
        let mut kept: Vec<_> = state.recorded_at.keys().cloned().collect();
        kept.sort();
        assert_eq!(kept, ["/live", "/new"]);
    }

    #[test]
    fn a_live_session_without_a_snapshot_is_not_current() {
        let mut state = Freshness::default();
        *state.live_sessions.entry("/repo".into()).or_default() += 1;
        assert!(!state.is_current("/repo", Instant::now()));
    }
}
