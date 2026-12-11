//! How busy each machine is: what it advertises in its sync payload and what
//! this machine keeps of its peers' adverts.
//!
//! Peers' loads live in memory only, stamped when their sync arrived: a load
//! older than the online window is no longer reported (`null`), like a peer
//! not heard from. A peer whose CadencR predates the load signal sends none;
//! it reads as `null`, never as an error.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::power;
use super::revocations::now_stamp;
use super::view::ONLINE_WINDOW_SECS;
use crate::app_state::AppState;

/// Env setting capping how many agents this machine runs at once; unset
/// means no limit. Only an explicit value is advertised.
const MAX_PARALLEL_ENV: &str = "CADENCR_MAX_PARALLEL";
/// The power source is read at most this often (a sync round asks once per
/// peer).
const POWER_TTL: Duration = Duration::from_secs(30);

/// The load a machine advertises about itself in its sync payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct LoadAdvert {
    /// Conversations with a turn running now.
    pub running_agents: u32,
    /// How many agents it runs at once; `null` when it set no limit.
    pub max_parallel: Option<u32>,
    /// `null` when the machine cannot tell (no battery information).
    pub on_battery: Option<bool>,
}

/// A machine's load as clients read it on `MeshNode`.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct NodeLoad {
    pub running_agents: u32,
    pub max_parallel: Option<u32>,
    pub on_battery: Option<bool>,
    /// When this machine received it (RFC 3339, UTC); now for this machine.
    pub reported_at: String,
}

impl NodeLoad {
    fn received(advert: &LoadAdvert) -> Self {
        Self {
            running_agents: advert.running_agents,
            max_parallel: advert.max_parallel,
            on_battery: advert.on_battery,
            reported_at: now_stamp(),
        }
    }
}

/// Peers' last loads, and this machine's cached power source.
#[derive(Default)]
pub struct PeerLoads {
    entries: Mutex<HashMap<String, (Instant, NodeLoad)>>,
    power: Mutex<Option<(Instant, Option<bool>)>>,
}

impl PeerLoads {
    /// What `peer` sent with its sync; `None` (an older peer) forgets the
    /// previous one.
    pub fn record(&self, peer: &str, advert: Option<&LoadAdvert>) {
        let mut entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        match advert {
            Some(advert) => {
                entries.insert(
                    peer.to_string(),
                    (Instant::now(), NodeLoad::received(advert)),
                );
            }
            None => {
                entries.remove(peer);
            }
        }
    }

    /// `peer`'s load, if it sent one within the online window.
    pub fn get(&self, peer: &str) -> Option<NodeLoad> {
        self.fresh_at(peer, Instant::now())
    }

    fn fresh_at(&self, peer: &str, now: Instant) -> Option<NodeLoad> {
        let window = Duration::from_secs(ONLINE_WINDOW_SECS.unsigned_abs());
        self.entries
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(peer)
            .filter(|(at, _)| now.saturating_duration_since(*at) <= window)
            .map(|(_, load)| load.clone())
    }

    pub fn forget(&self, peer: &str) {
        self.entries
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(peer);
    }

    /// This machine's power source, read again past [`POWER_TTL`]. The
    /// lock is not held across the read: a slow `pmset` never stalls a sync
    /// round or a nodes list (two callers may read it at once, harmlessly).
    async fn on_battery(&self) -> Option<bool> {
        let cached = *self.power.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, value)) = cached {
            if at.elapsed() < POWER_TTL {
                return value;
            }
        }
        let value = power::on_battery().await;
        *self.power.lock().unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), value));
        value
    }
}

/// This machine's load, as it advertises it.
pub async fn self_advert(state: &AppState) -> LoadAdvert {
    let running = state.active_turns.running_turns().await;
    LoadAdvert {
        running_agents: u32::try_from(running).unwrap_or(u32::MAX),
        max_parallel: explicit_max_parallel(),
        on_battery: state.mesh.net().loads.on_battery().await,
    }
}

/// This machine's load as clients read it.
pub async fn self_load(state: &AppState) -> NodeLoad {
    NodeLoad::received(&self_advert(state).await)
}

/// The explicit `CADENCR_MAX_PARALLEL` (the one reader of it); unset, blank,
/// zero or invalid is none.
pub fn explicit_max_parallel() -> Option<u32> {
    max_parallel(std::env::var(MAX_PARALLEL_ENV).ok().as_deref())
}

fn max_parallel(value: Option<&str>) -> Option<u32> {
    value?.trim().parse::<u32>().ok().filter(|max| *max > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const B: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";

    fn advert(running: u32) -> LoadAdvert {
        LoadAdvert {
            running_agents: running,
            max_parallel: Some(4),
            on_battery: Some(false),
        }
    }

    #[test]
    fn a_load_is_kept_while_fresh_and_dropped_by_an_older_peer() {
        let loads = PeerLoads::default();
        assert_eq!(loads.get(B), None);
        loads.record(B, Some(&advert(2)));
        let load = loads.get(B).unwrap();
        assert_eq!((load.running_agents, load.max_parallel), (2, Some(4)));
        assert_eq!(load.on_battery, Some(false));
        let later = Instant::now() + Duration::from_secs(ONLINE_WINDOW_SECS.unsigned_abs() + 1);
        assert_eq!(loads.fresh_at(B, later), None);
        // The same peer downgraded: its sync carries no load any more.
        loads.record(B, None);
        assert_eq!(loads.get(B), None);
        loads.record(B, Some(&advert(1)));
        loads.forget(B);
        assert_eq!(loads.get(B), None);
    }

    #[test]
    fn only_an_explicit_positive_limit_is_advertised() {
        assert_eq!(max_parallel(None), None);
        assert_eq!(max_parallel(Some("")), None);
        assert_eq!(max_parallel(Some("0")), None);
        assert_eq!(max_parallel(Some("lots")), None);
        assert_eq!(max_parallel(Some(" 5 ")), Some(5));
    }

    #[tokio::test]
    async fn this_machine_counts_no_running_agent_when_idle() {
        let state = AppState::with_pool(crate::shared::test_query_plan::migrated_pool().await);
        let load = self_load(&state).await;
        assert_eq!(load.running_agents, 0);
    }
}
