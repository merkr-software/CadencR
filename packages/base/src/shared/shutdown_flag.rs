//! Whether this service process is shutting down. Set once, never cleared: the
//! process ends next.

use std::sync::atomic::{AtomicBool, Ordering};

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

/// Record that the service has started shutting down.
pub fn raise() {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
}

/// True once the service has started shutting down. Stream readers use it to
/// end a turn that is closing because of the shutdown quietly, instead of
/// reporting "the agent stopped unexpectedly".
pub fn is_shutting_down() -> bool {
    SHUTTING_DOWN.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    #[test]
    fn stays_raised_once_the_shutdown_started() {
        assert!(!super::is_shutting_down());
        super::raise();
        super::raise();
        assert!(super::is_shutting_down());
    }
}
