//! Runtimes a quit is terminating. Killing a runtime mid-reply makes it report
//! an error; its stream reader must tell that end, which the quit asked for and
//! settles itself (`restart_continuations::dev_quit`), from an agent that failed.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use cadencr_agents::adapter::RuntimeSessionWeakHandle;

/// By session, and by exact runtime: a mark never covers a later runtime of
/// the same conversation.
#[derive(Default)]
pub(in crate::ws_session) struct QuitCloses {
    runtimes: Mutex<HashMap<i64, RuntimeSessionWeakHandle>>,
}

impl QuitCloses {
    pub(in crate::ws_session) fn mark(&self, session_id: i64, runtime: RuntimeSessionWeakHandle) {
        let mut runtimes = self.lock();
        runtimes.retain(|_, runtime| runtime.strong_count() > 0);
        runtimes.insert(session_id, runtime);
    }

    /// The runtime was not terminated after all: its errors are its own again.
    pub(in crate::ws_session) fn unmark(&self, session_id: i64) {
        self.lock().remove(&session_id);
    }

    pub(in crate::ws_session) fn contains(
        &self,
        session_id: i64,
        runtime: &RuntimeSessionWeakHandle,
    ) -> bool {
        self.lock()
            .get(&session_id)
            .is_some_and(|marked| marked.ptr_eq(runtime))
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<i64, RuntimeSessionWeakHandle>> {
        self.runtimes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_agents::adapter::{DummySession, RuntimeSessionHandle};
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn runtime() -> RuntimeSessionHandle {
        Arc::new(RwLock::new(Box::new(DummySession)))
    }

    #[test]
    fn a_mark_covers_only_the_runtime_the_quit_terminates() {
        let closes = QuitCloses::default();
        let (closing, later) = (runtime(), runtime());
        closes.mark(1, Arc::downgrade(&closing));

        assert!(closes.contains(1, &Arc::downgrade(&closing)));
        assert!(!closes.contains(1, &Arc::downgrade(&later)));
        assert!(!closes.contains(2, &Arc::downgrade(&closing)));

        closes.unmark(1);
        assert!(!closes.contains(1, &Arc::downgrade(&closing)));
    }
}
