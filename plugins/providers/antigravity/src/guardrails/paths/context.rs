//! Where the session works: its workspace and the places it may write.

use std::path::{Path, PathBuf};

use super::env::PathEnv;
use super::fs_path::path_starts_with;
#[cfg(test)]
use super::fs_path::{lexical_normalize, resolve_physical_path};

/// Session-scoped path context with a cached canonical workspace root.
#[derive(Debug, Clone)]
pub(crate) struct PathContext<'a> {
    pub(crate) workspace_root: PathBuf,
    canonical_workspace_root: Option<PathBuf>,
    pub(crate) env: &'a PathEnv,
}

impl<'a> PathContext<'a> {
    #[cfg(test)]
    pub(crate) fn new(workspace_root: &Path, env: &'a PathEnv) -> Self {
        let normalized = lexical_normalize(workspace_root);
        let canonical_workspace_root = resolve_physical_path(&normalized);
        Self {
            workspace_root: normalized,
            canonical_workspace_root,
            env,
        }
    }

    pub(crate) fn from_cached(
        workspace_root: &Path,
        canonical_workspace_root: Option<&Path>,
        env: &'a PathEnv,
    ) -> Self {
        Self {
            workspace_root: workspace_root.to_path_buf(),
            canonical_workspace_root: canonical_workspace_root.map(Path::to_path_buf),
            env,
        }
    }

    pub(super) fn is_in_workspace(&self, path: &Path) -> bool {
        path_starts_with(path, &self.workspace_root)
            || self
                .canonical_workspace_root
                .as_deref()
                .is_some_and(|canon| path_starts_with(path, canon))
    }

    pub(super) fn is_in_allowed_root(&self, path: &Path) -> bool {
        self.is_in_workspace(path)
            || path_starts_with(path, Path::new("/tmp"))
            || path_starts_with(path, Path::new("/dev/shm"))
            || path_starts_with(path, Path::new("/private/tmp"))
            || self
                .env
                .tmpdir_variants()
                .any(|tmpdir| path_starts_with(path, tmpdir))
            || self
                .env
                .brain_variants()
                .any(|brain| path_starts_with(path, brain))
    }
}
