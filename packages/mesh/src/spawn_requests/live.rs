//! Idempotency keys whose work runs in this process now: the creation of
//! their conversation, then its first prompt's delivery. A key held here is
//! in progress; a key the database holds without an answer and that is not
//! held here was left by a stopped service, and can be taken over at once.
//! One service process owns a database, so this set is the whole truth.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, PoisonError};

static LIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// Holds `key` until dropped (the work ended, failed or panicked).
#[derive(Debug)]
pub struct LiveKey(String);

impl Drop for LiveKey {
    fn drop(&mut self) {
        LIVE.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.0);
    }
}

/// Take `key`, or `None` while another call holds it.
pub fn hold(key: &str) -> Option<LiveKey> {
    LIVE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(key.to_string())
        .then(|| LiveKey(key.to_string()))
}

pub fn is_live(key: &str) -> bool {
    LIVE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_held_once_until_dropped() {
        let key = crate::shared::cross_machine_id::new_uuid();
        let held = hold(&key).unwrap();
        assert!(is_live(&key));
        assert!(hold(&key).is_none());
        drop(held);
        assert!(!is_live(&key));
        assert!(hold(&key).is_some());
    }
}
