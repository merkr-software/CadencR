//! Blobs are shared by content, so deleting one nothing refers to races a
//! writer storing the same bytes again: the writer finds the blob, then
//! records its reference, while the deletion read the blob as unused and
//! idle and removes it under the new reference. Every writer of a durable
//! blob reference therefore holds [`writing`] from storing the blob until
//! the row that refers to it is committed, and a deletion holds
//! [`reclaiming`] from its reference check to the removal: either the
//! deletion sees the reference, or the writer stores the blob again after it.

use std::sync::LazyLock;

use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

static REFERENCES: LazyLock<RwLock<()>> = LazyLock::new(RwLock::default);

/// A writer's hold: writers do not wait for each other.
pub type Writing = RwLockReadGuard<'static, ()>;

/// A deletion's hold: no writer stores or refers to a blob meanwhile.
pub type Reclaiming = RwLockWriteGuard<'static, ()>;

/// Hold until the row that refers to the blobs written is committed.
pub async fn writing() -> Writing {
    REFERENCES.read().await
}

/// Hold from the check that nothing refers to a blob until it is deleted.
pub async fn reclaiming() -> Reclaiming {
    REFERENCES.write().await
}

/// A deletion holds or waits for [`reclaiming`]: writers wait from now on.
#[cfg(any(test, feature = "test-support"))]
pub fn reclaim_pending() -> bool {
    REFERENCES.try_read().is_err()
}
