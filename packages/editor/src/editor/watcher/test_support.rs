//! What the watchers hold, for the tests of everything that subscribes to them.

use super::EditorWatchers;

impl EditorWatchers {
    /// `(subscribed clients, OS watchers)`.
    pub async fn counts(&self) -> (usize, usize) {
        let inner = self.inner.lock().await;
        (inner.clients.len(), inner.roots.len())
    }
}
