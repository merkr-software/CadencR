use std::path::{Path, PathBuf};

use axum::http::StatusCode;

use super::super::receipt::ManagedRevision;
use crate::domain::agents::providers::installed::descriptor::validate_provider_id;
use crate::domain::settings_store;
use crate::error::AppError;

#[derive(Debug, Clone)]
pub struct ManagedStorage {
    root: PathBuf,
}

impl ManagedStorage {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn production() -> Self {
        Self::new(settings_store::dir::data_sibling_dir(
            "provider-installations",
        ))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn provider_dir(&self, provider_id: &str) -> Result<PathBuf, AppError> {
        validate_provider_id(provider_id).map_err(|error| {
            AppError::coded(StatusCode::BAD_REQUEST, error.code.as_str(), error.message)
        })?;
        Ok(self.root.join(provider_id))
    }

    pub fn state_path(&self, provider_id: &str) -> Result<PathBuf, AppError> {
        Ok(self.provider_dir(provider_id)?.join("state.json"))
    }

    pub fn revision_dir(
        &self,
        provider_id: &str,
        revision: &ManagedRevision,
    ) -> Result<PathBuf, AppError> {
        validate_revision(revision)?;
        Ok(self
            .provider_dir(provider_id)?
            .join(&revision.version)
            .join(&revision.digest))
    }

    pub fn payload_dir(
        &self,
        provider_id: &str,
        revision: &ManagedRevision,
    ) -> Result<PathBuf, AppError> {
        Ok(self.revision_dir(provider_id, revision)?.join("payload"))
    }

    pub fn create_staging_dir(&self) -> Result<PathBuf, AppError> {
        let root = self.root.join(".staging");
        create_secure_dir(&root)?;
        let staging = root.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&staging).map_err(|error| {
            AppError::internal(format!("create managed staging directory: {error}"))
        })?;
        set_private_directory(&staging)?;
        Ok(staging)
    }

    pub fn blocklist_cache_path(&self) -> PathBuf {
        self.root.join("blocklist.json")
    }

    pub fn catalog_cache_path(&self) -> PathBuf {
        crate::domain::agents::providers::installed::managed::registry_catalog_cache::path(
            &self.root,
            super::super::catalog::pinned_catalog_url(),
        )
    }

    /// The managed installs on disk. A missing root means none; an unreadable
    /// one is an error, since an empty list would free ids still in use.
    pub(crate) fn provider_ids(&self) -> Result<Vec<String>, AppError> {
        let entries = match std::fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => {
                return Err(AppError::internal(format!(
                    "failed to list managed providers in {}: {error}",
                    self.root.display()
                )))
            }
        };
        let mut ids = entries
            .filter_map(|entry| {
                entry
                    .inspect_err(|error| {
                        tracing::warn!(root = %self.root.display(), %error, "skipping an unreadable managed provider entry");
                    })
                    .ok()
            })
            .filter(|entry| entry.path().is_dir())
            .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
            .filter(|id| !id.starts_with('.') && validate_provider_id(id).is_ok())
            .collect::<Vec<_>>();
        ids.sort();
        Ok(ids)
    }
}

fn validate_revision(revision: &ManagedRevision) -> Result<(), AppError> {
    semver::Version::parse(&revision.version).map_err(|error| {
        AppError::coded(
            StatusCode::BAD_REQUEST,
            "MANAGED_VERSION_INVALID",
            format!("managed provider version must be exact semantic version: {error}"),
        )
    })?;
    if revision.digest.len() != 64
        || !revision
            .digest
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MANAGED_DIGEST_INVALID",
            "managed provider digest must be 64 lowercase hexadecimal characters",
        ));
    }
    Ok(())
}

pub(super) fn create_secure_dir(path: &Path) -> Result<(), AppError> {
    std::fs::create_dir_all(path)
        .map_err(|error| AppError::internal(format!("create {}: {error}", path.display())))?;
    set_private_directory(path)
}

#[cfg(unix)]
fn set_private_directory(path: &Path) -> Result<(), AppError> {
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
        .map_err(|error| AppError::internal(format!("chmod {}: {error}", path.display())))
}

#[cfg(not(unix))]
fn set_private_directory(_path: &Path) -> Result<(), AppError> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An unreadable root used to list as empty, which freed ids still owned
    /// by installs on disk.
    #[test]
    fn an_unreadable_root_is_an_error_but_a_missing_one_is_empty() {
        let directory = tempfile::tempdir().unwrap();
        let missing = ManagedStorage::new(directory.path().join("absent"));
        assert!(missing.provider_ids().unwrap().is_empty());

        let not_a_directory = directory.path().join("file");
        std::fs::write(&not_a_directory, b"").unwrap();
        assert!(ManagedStorage::new(not_a_directory).provider_ids().is_err());
    }

    #[test]
    fn revision_paths_reject_traversal_and_non_digests() {
        let storage = ManagedStorage::new(PathBuf::from("/managed"));
        for revision in [
            ManagedRevision {
                version: "../x".into(),
                digest: "a".repeat(64),
            },
            ManagedRevision {
                version: "1.0.0".into(),
                digest: "nope".into(),
            },
        ] {
            assert!(storage.revision_dir("acme-agent", &revision).is_err());
        }
        assert!(storage
            .revision_dir(
                "../escape",
                &ManagedRevision {
                    version: "1.0.0".into(),
                    digest: "a".repeat(64),
                },
            )
            .is_err());
    }
}
