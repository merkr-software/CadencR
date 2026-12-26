//! In-memory mesh state of this process: the startup gate, change events,
//! the peer origins the remote listener accepts, machine pairing codes, what
//! each peer last said it is linked to, and per-peer backoff.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::{broadcast, Notify};

use super::client::PeerHttp;
use super::launch_queue::model::MeshQueueChanged;
use crate::domain::remote::pairing::PairingCodes;

/// A machine pairing code is typed or pasted on another machine: it lives
/// longer than a scanned QR.
pub const MACHINE_CODE_TTL: Duration = Duration::from_secs(10 * 60);
const BASE_BACKOFF: Duration = Duration::from_secs(30);
const MAX_BACKOFF: Duration = Duration::from_secs(5 * 60);

/// Sent to clients as `app/mesh_nodes_changed`: refetch `GET /api/mesh/nodes`.
#[derive(Debug, Clone, Serialize)]
pub struct MeshNodesChanged {
    pub reason: &'static str,
}

pub struct MeshNet {
    pub http: PeerHttp,
    pub gate: Gate,
    pub origins: PeerOrigins,
    pub machine_codes: PairingCodes,
    pub follow: super::follow_runtime::FollowNet,
    /// Peers' last advertised loads, and this machine's power source.
    pub loads: super::load::PeerLoads,
    events: broadcast::Sender<MeshNodesChanged>,
    queue_events: broadcast::Sender<MeshQueueChanged>,
    /// Ask the launch queue to look for deliveries now.
    pub(super) queue_wake: Notify,
    links: Mutex<HashMap<String, HashSet<String>>>,
    backoff: Mutex<HashMap<String, Backoff>>,
    online: Mutex<HashMap<String, bool>>,
    pub(super) wake: Notify,
    pub(super) rounds: tokio::sync::Mutex<()>,
    /// One revocation merge at a time: inbound and outbound syncs both merge.
    pub(super) merges: tokio::sync::Mutex<()>,
    /// One preferred-machine merge or reconcile at a time.
    pub(super) pins: tokio::sync::Mutex<()>,
    /// One device provisioning per (device uuid, machine) at a time.
    pub(super) provisioning: crate::shared::keyed_locks::KeyedLocks<(String, String)>,
    /// Refusals already audited: one that repeats every round is audited once
    /// per process.
    reported: Mutex<HashSet<String>>,
}

impl Default for MeshNet {
    fn default() -> Self {
        Self {
            http: PeerHttp::default(),
            gate: Gate::default(),
            origins: PeerOrigins::default(),
            machine_codes: PairingCodes::with_ttl(MACHINE_CODE_TTL),
            follow: super::follow_runtime::FollowNet::default(),
            loads: super::load::PeerLoads::default(),
            events: broadcast::channel(16).0,
            queue_events: broadcast::channel(64).0,
            queue_wake: Notify::new(),
            links: Mutex::default(),
            backoff: Mutex::default(),
            online: Mutex::default(),
            wake: Notify::new(),
            rounds: tokio::sync::Mutex::new(()),
            merges: tokio::sync::Mutex::new(()),
            reported: Mutex::default(),
            pins: tokio::sync::Mutex::new(()),
            provisioning: crate::shared::keyed_locks::KeyedLocks::default(),
        }
    }
}

impl MeshNet {
    /// Peer calls under `policy` (see [`super::address`]).
    pub fn with_policy(policy: super::address::AddressPolicy) -> Self {
        Self {
            http: PeerHttp::new(policy),
            ..Self::default()
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<MeshNodesChanged> {
        self.events.subscribe()
    }

    pub fn changed(&self, reason: &'static str) {
        // No subscriber is fine: nobody shows the list right now.
        if self.events.receiver_count() > 0 {
            crate::shared::discard::IgnoreClosed::ignore_closed(
                self.events.send(MeshNodesChanged { reason }),
            );
        }
    }

    pub fn subscribe_queue(&self) -> broadcast::Receiver<MeshQueueChanged> {
        self.queue_events.subscribe()
    }

    /// A queued launch changed: clients refetch `GET /api/mesh/queue`.
    pub fn queue_changed(&self, event: MeshQueueChanged) {
        if self.queue_events.receiver_count() > 0 {
            crate::shared::discard::IgnoreClosed::ignore_closed(self.queue_events.send(event));
        }
    }

    /// Ask the launch queue for a delivery pass now.
    pub fn wake_queue(&self) {
        self.queue_wake.notify_one();
    }

    /// Ask the sync loop for a round now (pairing, revocation, sync-now).
    pub fn wake_sync(&self) {
        self.wake.notify_one();
    }

    /// What `peer` last reported holding a token for; `None` before it said.
    pub fn links_of(&self, peer: &str) -> Option<HashSet<String>> {
        self.links
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(peer)
            .cloned()
    }

    pub fn set_links(&self, peer: &str, linked: HashSet<String>) {
        self.links
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(peer.to_string(), linked);
    }

    /// Whether `peer`'s backoff allows a call now (a forced round ignores it).
    pub fn due(&self, peer: &str, now: Instant) -> bool {
        self.backoff
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(peer)
            .is_none_or(|backoff| backoff.next_attempt <= now)
    }

    /// Record a call outcome; returns whether the peer's reachability flipped.
    pub fn record_outcome(&self, peer: &str, reachable: bool, now: Instant) -> bool {
        let mut backoff = self.backoff.lock().unwrap_or_else(PoisonError::into_inner);
        if reachable {
            backoff.remove(peer);
        } else {
            let entry = backoff.entry(peer.to_string()).or_insert(Backoff {
                delay: BASE_BACKOFF / 2,
                next_attempt: now,
            });
            entry.delay = (entry.delay * 2).min(MAX_BACKOFF);
            entry.next_attempt = now + entry.delay;
        }
        let mut online = self.online.lock().unwrap_or_else(PoisonError::into_inner);
        online.insert(peer.to_string(), reachable) != Some(reachable)
    }

    /// Whether this machine's last exchange with `peer` failed: true until a
    /// call to it succeeds or it syncs with this machine again.
    pub fn last_call_failed(&self, peer: &str) -> bool {
        self.online
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(peer)
            == Some(&false)
    }

    /// Whether `refusal` is reported for the first time in this process.
    pub(super) fn first_report(&self, refusal: String) -> bool {
        self.reported
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(refusal)
    }

    /// Forget everything held about an unpaired machine.
    pub fn forget(&self, peer: &str) {
        self.loads.forget(peer);
        self.links
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(peer);
        self.backoff
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(peer);
        self.online
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(peer);
    }
}

struct Backoff {
    delay: Duration,
    next_attempt: Instant,
}

/// "Sync first, then open the gate": after a restart, the remote listener
/// serves the mesh (devices, node tokens other than `mesh.sync`) only once
/// every linked peer has either synced (its revocations applied) or proved
/// unreachable (it has nothing to tell). A peer that answered but whose
/// state could not be applied keeps the gate closed until a later round
/// succeeds. Open by default: only the service startup closes it.
#[derive(Default)]
pub struct Gate {
    state: Mutex<GateState>,
    /// A request was refused since the gate last closed.
    refused: AtomicBool,
}

#[derive(Debug, Default, Clone, PartialEq)]
enum GateState {
    #[default]
    Open,
    /// Waiting for the first round to read the peers.
    Starting,
    Waiting(HashSet<String>),
}

impl Gate {
    pub fn is_open(&self) -> bool {
        *self.lock() == GateState::Open
    }

    pub fn close_for_startup(&self) {
        *self.lock() = GateState::Starting;
        self.refused.store(false, Ordering::Relaxed);
    }

    /// Whether this is the first request refused since the gate closed:
    /// a refusal is expected while it is closed, so only the first is worth
    /// a line in the log.
    pub fn first_refusal(&self) -> bool {
        !self.refused.swap(true, Ordering::Relaxed)
    }

    /// Each round names the peers it can call. The first one sets who the
    /// gate waits for; later ones drop a peer that can no longer be called
    /// (unpaired, its token refused, no address left): it has nothing more
    /// to tell this machine.
    pub fn wait_for(&self, callable: HashSet<String>) {
        let mut state = self.lock();
        match &mut *state {
            GateState::Open => return,
            GateState::Starting => *state = GateState::Waiting(callable),
            GateState::Waiting(pending) => pending.retain(|peer| callable.contains(peer)),
        }
        if matches!(&*state, GateState::Waiting(pending) if pending.is_empty()) {
            *state = GateState::Open;
            tracing::info!("mesh gate open: no linked peer left to hear from");
        }
    }

    /// `peer` synced, or proved unreachable.
    pub fn settled(&self, peer: &str) {
        let mut state = self.lock();
        if let GateState::Waiting(pending) = &mut *state {
            pending.remove(peer);
            if pending.is_empty() {
                *state = GateState::Open;
                tracing::info!("mesh gate open: every linked peer synced or is offline");
            }
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, GateState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Origins (`https://host[:port]`) of paired peers: pages they serve may call
/// this machine cross-origin (CORS, WebSocket `Origin`, CSP `connect-src` of
/// pages served here). Nothing else is added.
#[derive(Clone, Default)]
pub struct PeerOrigins {
    inner: Arc<RwLock<Arc<[String]>>>,
}

impl PeerOrigins {
    pub fn contains(&self, origin: &str) -> bool {
        self.snapshot().iter().any(|allowed| allowed == origin)
    }

    pub fn snapshot(&self) -> Arc<[String]> {
        Arc::clone(&self.inner.read().unwrap_or_else(PoisonError::into_inner))
    }

    pub fn replace(&self, origins: Vec<String>) {
        *self.inner.write().unwrap_or_else(PoisonError::into_inner) = origins.into();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gate_opens_once_every_linked_peer_settled() {
        let gate = Gate::default();
        assert!(gate.is_open(), "open unless the service startup closes it");
        gate.close_for_startup();
        assert!(!gate.is_open());
        gate.settled("a");
        assert!(!gate.is_open(), "nothing counts before the peers are known");
        gate.wait_for(HashSet::from(["a".to_string(), "b".to_string()]));
        gate.settled("a");
        assert!(!gate.is_open());
        gate.settled("b");
        assert!(gate.is_open());
        gate.wait_for(HashSet::from(["c".to_string()]));
        assert!(gate.is_open(), "a later round never closes it again");

        let lonely = Gate::default();
        lonely.close_for_startup();
        lonely.wait_for(HashSet::new());
        assert!(lonely.is_open());

        // A waited-for peer that can no longer be called (it refused this
        // machine's token) stops holding the gate.
        let refused = Gate::default();
        refused.close_for_startup();
        refused.wait_for(HashSet::from(["a".to_string(), "b".to_string()]));
        refused.settled("a");
        refused.wait_for(HashSet::from(["a".to_string()]));
        assert!(refused.is_open());
    }

    #[test]
    fn only_the_first_refusal_of_a_closed_period_is_reported() {
        let gate = Gate::default();
        gate.close_for_startup();
        assert!(gate.first_refusal());
        assert!(!gate.first_refusal());
        gate.close_for_startup();
        assert!(gate.first_refusal(), "a new closed period");
    }

    #[test]
    fn backoff_doubles_up_to_a_cap_and_resets_on_success() {
        let net = MeshNet::default();
        let now = Instant::now();
        assert!(net.due("p", now));
        assert!(!net.last_call_failed("p"), "never called");
        assert!(
            net.record_outcome("p", false, now),
            "first outcome is a change"
        );
        assert!(!net.due("p", now + Duration::from_secs(29)));
        assert!(net.due("p", now + Duration::from_secs(30)));
        for _ in 0..10 {
            assert!(!net.record_outcome("p", false, now));
        }
        assert!(net.due("p", now + MAX_BACKOFF));
        assert!(net.last_call_failed("p"));
        assert!(net.record_outcome("p", true, now));
        assert!(net.due("p", now));
        assert!(!net.last_call_failed("p"));
    }

    #[test]
    fn peer_origins_match_exactly() {
        let origins = PeerOrigins::default();
        origins.replace(vec!["https://10.0.0.2:5006".into()]);
        assert!(origins.contains("https://10.0.0.2:5006"));
        assert!(!origins.contains("https://10.0.0.2:5007"));
    }
}
