//! Verified catalogs, kept in memory per cache file: a catalog version is
//! verified once, then served from memory while its cache file and the trust
//! it was verified under stay the same.
use super::trust::ManagedTrustStore;
use crate::shared::file_stamp::Stamp;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// The memory cannot be trusted after a panic under its lock. Each catalog
/// reports it under its own error code.
#[derive(Debug, thiserror::Error)]
#[error("marketplace verified catalog memory is poisoned: {0}")]
pub struct MemoPoisoned(String);

struct Entry<T> {
    stamp: Stamp,
    trust: String,
    value: T,
}

/// One kind of verified catalog, by cache file.
pub struct VerifiedMemo<T> {
    entries: OnceLock<Mutex<HashMap<PathBuf, Entry<T>>>>,
}

impl<T> Default for VerifiedMemo<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> VerifiedMemo<T> {
    pub const fn new() -> Self {
        Self {
            entries: OnceLock::new(),
        }
    }
}

impl<T: Clone> VerifiedMemo<T> {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<PathBuf, Entry<T>>>, MemoPoisoned> {
        self.entries
            .get_or_init(Default::default)
            .lock()
            .map_err(|error| MemoPoisoned(error.to_string()))
    }

    /// What was verified under `trust` for this exact version of the cache
    /// file at `path`, while `current` still accepts it (its validity window).
    pub fn recall(
        &self,
        path: &Path,
        stamp: &Stamp,
        trust: &ManagedTrustStore,
        current: impl Fn(&T) -> bool,
    ) -> Result<Option<T>, MemoPoisoned> {
        let fingerprint = trust.fingerprint();
        Ok(self
            .lock()?
            .get(path)
            .filter(|entry| entry.stamp == *stamp && entry.trust == fingerprint)
            .filter(|entry| current(&entry.value))
            .map(|entry| entry.value.clone()))
    }

    /// Record that the cache file at `path`, as `stamp` identifies it, holds
    /// `value`, verified under `trust`.
    pub fn remember(
        &self,
        path: &Path,
        stamp: Stamp,
        trust: &ManagedTrustStore,
        value: T,
    ) -> Result<(), MemoPoisoned> {
        self.lock()?.insert(
            path.to_path_buf(),
            Entry {
                stamp,
                trust: trust.fingerprint(),
                value,
            },
        );
        Ok(())
    }
}
