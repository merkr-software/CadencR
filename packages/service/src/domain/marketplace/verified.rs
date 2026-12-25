//! Verified catalogs, kept in memory per cache file: a catalog version is
//! verified once, then served from memory while its cache file and the trust
//! it was verified under stay the same.
use super::invalid;
use crate::domain::agents::providers::installed::managed::trust::ManagedTrustStore;
use crate::error::AppError;
use crate::shared::file_stamp::Stamp;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

struct Entry<T> {
    stamp: Stamp,
    trust: String,
    value: T,
}

/// One kind of verified catalog, by cache file.
pub(crate) struct VerifiedMemo<T> {
    entries: OnceLock<Mutex<HashMap<PathBuf, Entry<T>>>>,
}

impl<T: Clone> VerifiedMemo<T> {
    pub(crate) const fn new() -> Self {
        Self {
            entries: OnceLock::new(),
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<PathBuf, Entry<T>>>, AppError> {
        self.entries
            .get_or_init(Default::default)
            .lock()
            .map_err(|error| invalid(format!("verified catalog memory is poisoned: {error}")))
    }

    /// What was verified under `trust` for this exact version of the cache
    /// file at `path`, while `current` still accepts it (its validity window).
    pub(crate) fn recall(
        &self,
        path: &Path,
        stamp: &Stamp,
        trust: &ManagedTrustStore,
        current: impl Fn(&T) -> bool,
    ) -> Result<Option<T>, AppError> {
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
    pub(crate) fn remember(
        &self,
        path: &Path,
        stamp: Stamp,
        trust: &ManagedTrustStore,
        value: T,
    ) -> Result<(), AppError> {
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
