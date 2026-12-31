//! Tracks live remote WebSocket sessions so that revoking a device or turning
//! remote access off can force-close open connections immediately (not just
//! block reconnects).
//!
//! Each remote WS upgrade registers a [`CancellationToken`]; the connection
//! task races the socket against `token.cancelled()`, so cancelling drops the
//! socket without any change to the streaming loops themselves. Revoke cancels
//! every token belonging to the device; stopping the listener cancels them all.
//! Upgraded sockets outlive the HTTP server's graceful shutdown (axum-server
//! stops tracking a connection once hyper hands it off), so this registry is
//! the only thing that closes them.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use tokio_util::sync::CancellationToken;
use tracing::warn;

/// How long a device stays away before its return is worth announcing. A phone
/// drops its sockets each time its screen turns off, so without this an evening
/// of remote control announces the same phone at every glance.
const RETURN_ANNOUNCED_AFTER: Duration = Duration::from_secs(4 * 60 * 60);

#[derive(Default)]
struct Inner {
    next_id: u64,
    sessions: HashMap<u64, (i64, CancellationToken)>,
    /// Parent of every session token for the current listener. Cancelled by
    /// [`LiveSessions::cancel_all`] and left cancelled until the next listener
    /// start calls [`LiveSessions::reopen`], so a socket whose upgrade was
    /// already in flight when the listener stopped is closed as it registers.
    scope: CancellationToken,
    /// Devices revoked since launch. Device ids come from an `AUTOINCREMENT`
    /// key and revocation is a soft delete, so an id is never reused; keeping
    /// them lets a socket authenticated just before the revoke (its upgrade
    /// completing after it) be closed as it registers.
    revoked: HashSet<i64>,
    /// The devices already announced, with when each was: then, or when it last
    /// closed its last socket. Wall-clock time: a monotonic clock stops
    /// while the computer sleeps, and would hide a device back after a night.
    last_seen: HashMap<i64, SystemTime>,
}

impl Inner {
    fn is_live(&self, device_id: i64) -> bool {
        self.sessions.values().any(|(other, _)| *other == device_id)
    }

    /// Whether a socket opened now is worth announcing: the device never was, or
    /// is back after long enough. A clock set back in between counts as long
    /// enough.
    fn is_arrival(&self, device_id: i64, now: SystemTime) -> bool {
        let Some(seen) = self.last_seen.get(&device_id) else {
            return true;
        };
        !self.is_live(device_id)
            && now
                .duration_since(*seen)
                .map_or(true, |away| away >= RETURN_ANNOUNCED_AFTER)
    }
}

/// Registry of live remote sessions keyed by an internal connection id.
#[derive(Default)]
pub struct LiveSessions {
    inner: Mutex<Inner>,
}

/// RAII guard returned by [`LiveSessions::register`]. Dropping it deregisters
/// the session, so a normal disconnect can't leak entries.
pub struct SessionGuard {
    registry: std::sync::Weak<LiveSessions>,
    id: u64,
    pub token: CancellationToken,
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            let mut inner = registry.lock_inner();
            let Some((device_id, _)) = inner.sessions.remove(&self.id) else {
                return;
            };
            if !inner.is_live(device_id) {
                if let Some(seen) = inner.last_seen.get_mut(&device_id) {
                    *seen = SystemTime::now();
                }
            }
        }
    }
}

impl LiveSessions {
    fn lock_inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|poisoned| {
            warn!("remote live-session registry lock was poisoned; recovering state");
            self.inner.clear_poison();
            poisoned.into_inner()
        })
    }

    /// Register a session for `device_id`, returning a guard whose `token` the
    /// connection should select on, plus whether the device *arrives* with it:
    /// it was never announced, or had no socket open for the last
    /// [`RETURN_ANNOUNCED_AFTER`]. The caller announces it then: once, however
    /// many sockets it opens and however often it drops them — computed inside
    /// the lock so concurrent upgrades can't both observe themselves as first.
    /// The guard deregisters on drop.
    pub fn register(self: &std::sync::Arc<Self>, device_id: i64) -> (SessionGuard, bool) {
        self.register_at(device_id, SystemTime::now())
    }

    fn register_at(
        self: &std::sync::Arc<Self>,
        device_id: i64,
        now: SystemTime,
    ) -> (SessionGuard, bool) {
        let mut inner = self.lock_inner();
        let arrives = inner.is_arrival(device_id, now);
        let guard = self.open(&mut inner, device_id);
        // A session closed at birth is not a connection worth announcing.
        let arrives = arrives && !guard.token.is_cancelled();
        if arrives {
            inner.last_seen.insert(device_id, now);
        }
        (guard, arrives)
    }

    /// Open a session in `inner`. For a revoked device or a stopped listener it
    /// is closed at birth, and never counts as live.
    fn open(self: &std::sync::Arc<Self>, inner: &mut Inner, device_id: i64) -> SessionGuard {
        let token = inner.scope.child_token();
        if inner.revoked.contains(&device_id) {
            token.cancel();
        }
        let id = inner.next_id;
        inner.next_id += 1;
        if !token.is_cancelled() {
            inner.sessions.insert(id, (device_id, token.clone()));
        }
        SessionGuard {
            registry: std::sync::Arc::downgrade(self),
            id,
            token,
        }
    }

    /// Open a session that announces nothing. When it brings the device back, it
    /// ends the absence the `/ws` one goes by: that arrival is still to announce.
    fn open_beside(self: &std::sync::Arc<Self>, device_id: i64, now: SystemTime) -> SessionGuard {
        let mut inner = self.lock_inner();
        if inner.is_arrival(device_id, now) {
            inner.last_seen.remove(&device_id);
        }
        self.open(&mut inner, device_id)
    }

    /// Run `socket`, a connection of `device_id` beside its `/ws` one (the one
    /// that announces the device, whichever comes first): `true` once it
    /// ends by itself, `false` when it was dropped because the device was
    /// revoked or remote access turned off. Registered as long as it runs.
    pub async fn run(
        self: &std::sync::Arc<Self>,
        device_id: i64,
        socket: impl Future<Output = ()>,
    ) -> bool {
        let guard = self.open_beside(device_id, SystemTime::now());
        tokio::select! {
            () = socket => true,
            () = guard.token.cancelled() => false,
        }
    }

    /// Cancel every live session belonging to `device_id` (called on revoke),
    /// and close any socket the device registers afterwards.
    pub fn cancel_device(&self, device_id: i64) {
        let mut inner = self.lock_inner();
        inner.revoked.insert(device_id);
        for (other, token) in inner.sessions.values() {
            if *other == device_id {
                token.cancel();
            }
        }
    }

    /// Cancel every live session (called when the remote listener stops). Any
    /// session registered afterwards is cancelled immediately until
    /// [`Self::reopen`] runs for the next listener.
    pub fn cancel_all(&self) {
        self.lock_inner().scope.cancel();
    }

    /// Accept new sessions again after [`Self::cancel_all`]; called when a new
    /// listener starts. Leaves an open scope (and its sessions) untouched.
    pub fn reopen(&self) {
        let mut inner = self.lock_inner();
        if inner.scope.is_cancelled() {
            inner.scope = CancellationToken::new();
        }
    }

    /// The distinct device ids with at least one live session right now: the
    /// host's "N connected" count (a device with several open tabs counts
    /// once) and each device's "connected" state. The push
    /// dispatcher uses this to skip devices that already hold a WebSocket — a
    /// foregrounded tab gets the live/in-app path, so pushing to it too would
    /// double-notify.
    pub fn connected_device_ids(&self) -> std::collections::HashSet<i64> {
        let inner = self.lock_inner();
        inner
            .sessions
            .values()
            .map(|(device_id, _)| *device_id)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn cancel_targets_only_the_revoked_device() {
        let registry = Arc::new(LiveSessions::default());
        let (keep, _) = registry.register(1);
        let (drop_me, _) = registry.register(2);

        registry.cancel_device(2);

        assert!(!keep.token.is_cancelled());
        assert!(drop_me.token.is_cancelled());
    }

    #[test]
    fn cancel_all_cancels_every_session_until_reopened() {
        let registry = Arc::new(LiveSessions::default());
        let (a, _) = registry.register(1);
        let (b, _) = registry.register(1);
        let (c, _) = registry.register(2);

        registry.cancel_all();

        assert!(a.token.is_cancelled());
        assert!(b.token.is_cancelled());
        assert!(c.token.is_cancelled());
        // An upgrade that completes after the listener stopped is closed too.
        let (late, _) = registry.register(3);
        assert!(late.token.is_cancelled());

        // The next listener accepts sessions again.
        registry.reopen();
        let (fresh, _) = registry.register(3);
        assert!(!fresh.token.is_cancelled());
        // Reopening an open scope must not detach live sessions from it.
        registry.reopen();
        registry.cancel_all();
        assert!(fresh.token.is_cancelled());
    }

    #[test]
    fn revoked_device_sessions_registered_later_are_cancelled() {
        let registry = Arc::new(LiveSessions::default());
        registry.cancel_device(4);
        let (late, late_first) = registry.register(4);
        let (other, _) = registry.register(5);
        assert!(late.token.is_cancelled());
        assert!(
            !late_first,
            "a socket closed at birth is not a new connection"
        );
        assert!(!other.token.is_cancelled());
    }

    #[test]
    fn connected_device_count_dedupes_by_device() {
        let registry = Arc::new(LiveSessions::default());
        let _a1 = registry.register(1);
        let _a2 = registry.register(1); // same device, second tab
        let _b = registry.register(2);
        assert_eq!(registry.connected_device_ids().len(), 2);
    }

    #[test]
    fn register_flags_a_device_once_until_it_stays_away() {
        let registry = Arc::new(LiveSessions::default());
        let (first, first_flag) = registry.register(1);
        let (_second, second_flag) = registry.register(1); // same device, second tab
        let (_other, other_flag) = registry.register(2);
        assert!(first_flag, "first socket for a device should be flagged");
        assert!(
            !second_flag,
            "a second concurrent socket must not be flagged"
        );
        assert!(other_flag, "a different device's first socket is flagged");

        // A phone locked and unlocked is the same visit, however often.
        drop(first);
        drop(_second);
        for _ in 0..3 {
            let (_again, again_flag) = registry.register(1);
            assert!(!again_flag, "a short absence is not a new arrival");
        }

        // The absence is counted from the last socket closed.
        let later = SystemTime::now() + RETURN_ANNOUNCED_AFTER + Duration::from_secs(1);
        let (_back, back_flag) = registry.register_at(1, later);
        assert!(back_flag, "back after a long absence is announced");
        let (_tab, tab_flag) = registry.register_at(1, later);
        assert!(!tab_flag, "but only by its first socket");
    }

    #[test]
    fn a_long_visit_is_announced_once() {
        let registry = Arc::new(LiveSessions::default());
        let (_first, first_flag) = registry.register(1);
        assert!(first_flag);
        let later = SystemTime::now() + RETURN_ANNOUNCED_AFTER * 2;
        let (_tab, tab_flag) = registry.register_at(1, later);
        assert!(!tab_flag, "it never left");
    }

    #[tokio::test]
    async fn a_socket_beside_the_first_one_leaves_the_device_to_announce() {
        let registry = Arc::new(LiveSessions::default());
        // It ended before the app's own socket came.
        assert!(registry.run(1, async {}).await);
        let (first, first_flag) = registry.register(1);
        assert!(first_flag);
        drop(first);

        // It is still open when the app's own socket comes.
        registry
            .run(2, async {
                let (_guard, flag) = registry.register(2);
                assert!(flag);
            })
            .await;
    }

    #[test]
    fn a_device_back_by_another_socket_is_still_announced() {
        let registry = Arc::new(LiveSessions::default());
        drop(registry.register(1));
        // Its terminal reconnects before the app's own socket.
        let later = SystemTime::now() + RETURN_ANNOUNCED_AFTER * 2;
        let _terminal = registry.open_beside(1, later);
        let (_app, app_flag) = registry.register_at(1, later);
        assert!(app_flag);

        // A terminal opened during the visit changes nothing.
        let _other_terminal = registry.open_beside(1, later);
        let (_tab, tab_flag) = registry.register_at(1, later);
        assert!(!tab_flag);
    }

    #[test]
    fn a_socket_refused_while_the_listener_was_off_hides_no_arrival() {
        let registry = Arc::new(LiveSessions::default());
        registry.cancel_all();
        let (refused, refused_flag) = registry.register(1);
        assert!(!refused_flag);
        assert!(registry.connected_device_ids().is_empty());
        drop(refused);

        registry.reopen();
        let (_guard, flag) = registry.register(1);
        assert!(flag);
    }

    #[test]
    fn a_clock_set_back_announces_rather_than_hides() {
        let registry = Arc::new(LiveSessions::default());
        drop(registry.register(1));
        let (_guard, flag) =
            registry.register_at(1, SystemTime::now() - Duration::from_secs(24 * 60 * 60));
        assert!(flag);
    }

    #[test]
    fn guard_deregisters_on_drop() {
        let registry = Arc::new(LiveSessions::default());
        {
            let (_guard, _) = registry.register(7);
            assert_eq!(registry.inner.lock().unwrap().sessions.len(), 1);
        }
        assert_eq!(registry.inner.lock().unwrap().sessions.len(), 0);
        // Cancelling a now-empty device is a no-op (must not panic).
        registry.cancel_device(7);
    }

    #[tokio::test]
    async fn a_socket_is_live_exactly_as_long_as_it_runs() {
        let registry = Arc::new(LiveSessions::default());
        let connected = |registry: &LiveSessions| registry.connected_device_ids().contains(&7);

        let ending = registry.run(7, async {
            assert!(connected(&registry));
        });
        assert!(!connected(&registry), "not before its upgrade");
        assert!(ending.await, "it ended by itself");
        assert!(!connected(&registry));

        let (dropped_tx, dropped_rx) = tokio::sync::oneshot::channel::<()>();
        let running = registry.run(7, async move {
            let _held_by_the_socket = dropped_tx;
            std::future::pending().await
        });
        let revoking = async {
            assert!(connected(&registry));
            registry.cancel_device(7);
        };
        let (ended_by_itself, ()) = tokio::join!(running, revoking);
        assert!(!ended_by_itself);
        assert!(dropped_rx.await.is_err(), "the socket is dropped");
        assert!(!connected(&registry));
    }

    #[test]
    fn live_session_methods_do_not_panic_after_lock_poison() {
        let registry = Arc::new(LiveSessions::default());
        let poison_target = Arc::clone(&registry);
        let _ = std::thread::spawn(move || {
            let _guard = poison_target.inner.lock().unwrap();
            panic!("poison live sessions lock");
        })
        .join();

        let register_result = std::panic::catch_unwind(|| registry.register(9));
        assert!(register_result.is_ok());
        let cancel_result = std::panic::catch_unwind(|| registry.cancel_device(9));
        assert!(cancel_result.is_ok());
        let cancel_all_result = std::panic::catch_unwind(|| registry.cancel_all());
        assert!(cancel_all_result.is_ok());
        let reopen_result = std::panic::catch_unwind(|| registry.reopen());
        assert!(reopen_result.is_ok());
        let ids_result = std::panic::catch_unwind(|| registry.connected_device_ids());
        assert!(ids_result.is_ok());
    }
}
