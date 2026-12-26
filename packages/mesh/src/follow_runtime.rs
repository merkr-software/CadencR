//! In-memory side of following conversations across machines: which follow
//! loops run in this process, the wake-ups of follow requests waiting here,
//! and the change events clients refetch on.

use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tokio::sync::broadcast;

use crate::shared::discard::IgnoreClosed;

/// Sent to clients as `app/mesh_follow_changed`: refetch the remote follows
/// of conversation `feature_id` (`GET /api/features/{id}/remote-follows`).
#[derive(Debug, Clone, Serialize)]
pub struct MeshFollowChanged {
    pub feature_id: i64,
}

pub struct FollowNet {
    events: broadcast::Sender<MeshFollowChanged>,
    /// A conversation here changed for the machines following it (a turn
    /// they wait for ended): wakes their waiting follow requests.
    bumps: broadcast::Sender<i64>,
    /// A follow here was asked for again (a message that waits for its
    /// turn end): wakes its loop out of a retry backoff.
    nudges: broadcast::Sender<i64>,
    running: Mutex<HashSet<i64>>,
}

impl Default for FollowNet {
    fn default() -> Self {
        Self {
            events: broadcast::channel(64).0,
            bumps: broadcast::channel(64).0,
            nudges: broadcast::channel(64).0,
            running: Mutex::default(),
        }
    }
}

impl FollowNet {
    pub fn subscribe(&self) -> broadcast::Receiver<MeshFollowChanged> {
        self.events.subscribe()
    }

    pub fn changed(&self, feature_id: i64) {
        // No subscriber is fine: no client shows it right now.
        if self.events.receiver_count() > 0 {
            self.events
                .send(MeshFollowChanged { feature_id })
                .ignore_closed();
        }
    }

    pub fn subscribe_bumps(&self) -> broadcast::Receiver<i64> {
        self.bumps.subscribe()
    }

    /// Wake the follow requests waiting on `session_id`.
    pub fn bump(&self, session_id: i64) {
        if self.bumps.receiver_count() > 0 {
            self.bumps.send(session_id).ignore_closed();
        }
    }

    pub fn subscribe_nudges(&self) -> broadcast::Receiver<i64> {
        self.nudges.subscribe()
    }

    /// Wake the loop of follow `id` if it waits to retry.
    pub fn nudge(&self, id: i64) {
        if self.nudges.receiver_count() > 0 {
            self.nudges.send(id).ignore_closed();
        }
    }

    /// Claim the loop of follow `id`; false when one already runs.
    pub fn claim(&self, id: i64) -> bool {
        self.running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id)
    }

    pub fn release(&self, id: i64) {
        self.running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_loop_per_follow() {
        let net = FollowNet::default();
        assert!(net.claim(3));
        assert!(!net.claim(3));
        net.release(3);
        assert!(net.claim(3));
    }
}
