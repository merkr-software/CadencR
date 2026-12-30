//! The user's directories, as the path rules know them.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::expand::EnvVars;
use super::fs_path::{
    lexical_normalize, path_eq, path_starts_with, resolve_physical_path, strip_path_prefix,
};

/// Process-constant environment paths cached once at connector startup.
#[derive(Debug, Clone)]
pub(crate) struct PathEnv {
    pub(crate) home: Option<PathBuf>,
    pub(crate) canonical_home: Option<PathBuf>,
    pub(crate) xdg_data_home: Option<PathBuf>,
    pub(crate) tmpdir: Option<PathBuf>,
    pub(crate) canonical_tmpdir: Option<PathBuf>,
    pub(crate) brain: Option<PathBuf>,
    pub(crate) canonical_brain: Option<PathBuf>,
    pub(crate) username: Option<String>,
    cadencr_db_dirs: Vec<PathBuf>,
}

impl PathEnv {
    pub(crate) fn from_env(brain: Option<PathBuf>) -> Self {
        let env_path = |key| {
            std::env::var_os(key)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        };
        Self::new(
            env_path("HOME"),
            env_path("XDG_DATA_HOME"),
            env_path("TMPDIR"),
            brain,
        )
    }

    pub(crate) fn new(
        home: Option<PathBuf>,
        xdg_data_home: Option<PathBuf>,
        tmpdir: Option<PathBuf>,
        brain: Option<PathBuf>,
    ) -> Self {
        let (home, canonical_home) = norm_and_canonical(home);
        let username = home
            .as_deref()
            .and_then(Path::file_name)
            .and_then(OsStr::to_str)
            .map(str::to_owned);
        let (xdg_data_home, canonical_xdg) = norm_and_canonical(xdg_data_home);
        let (tmpdir, canonical_tmpdir) = norm_and_canonical(tmpdir);
        let brain_raw = brain.or_else(|| {
            home.as_deref()
                .map(|h| h.join(".gemini/antigravity-cli/brain"))
        });
        let (brain, canonical_brain) = norm_and_canonical(brain_raw);
        let mut env = Self {
            home,
            canonical_home,
            xdg_data_home,
            tmpdir,
            canonical_tmpdir,
            brain,
            canonical_brain,
            username,
            cadencr_db_dirs: Vec::new(),
        };
        let mut db_dirs = Vec::new();
        for home in env.home_variants() {
            push_unique_path(&mut db_dirs, home.join(".cadencr/database"));
            push_unique_path(&mut db_dirs, home.join(".local/share/cadencr/database"));
        }
        for xdg in distinct_path_pair(env.xdg_data_home.as_deref(), canonical_xdg.as_deref()) {
            push_unique_path(&mut db_dirs, xdg.join("cadencr/database"));
        }
        env.cadencr_db_dirs = db_dirs;
        env
    }

    pub(super) fn vars(&self) -> EnvVars<'_> {
        EnvVars {
            home: self.home.as_deref(),
            xdg_data_home: self.xdg_data_home.as_deref(),
            tmpdir: self.tmpdir.as_deref(),
            username: self.username.as_deref(),
        }
    }

    pub(super) fn home_variants(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.home.as_deref(), self.canonical_home.as_deref())
    }

    pub(in super::super) fn is_in_home(&self, path: &Path) -> bool {
        self.home_variants()
            .any(|home| path_starts_with(path, home))
    }

    pub(super) fn tmpdir_variants(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.tmpdir.as_deref(), self.canonical_tmpdir.as_deref())
    }

    pub(super) fn brain_variants(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.brain.as_deref(), self.canonical_brain.as_deref())
    }

    pub(super) fn cadencr_db_dirs(&self) -> &[PathBuf] {
        &self.cadencr_db_dirs
    }

    pub(super) fn touches_cadencr_db(&self, path: &Path) -> bool {
        self.cadencr_db_dirs
            .iter()
            .any(|db_dir| path_starts_with(path, db_dir))
    }

    pub(super) fn deletes_cadencr_db(&self, path: &Path) -> bool {
        self.cadencr_db_dirs
            .iter()
            .any(|db_dir| path_starts_with(path, db_dir) || path_starts_with(db_dir, path))
    }

    pub(super) fn is_under_home_entry(&self, path: &Path, entries: &[&str]) -> bool {
        self.home_variants().any(|home| {
            strip_path_prefix(path, home).is_some_and(|rel| {
                entries
                    .iter()
                    .any(|entry| path_starts_with(&rel, Path::new(entry)))
            })
        })
    }

    /// Whether `path` is a directory of the home that holds one of `entries`.
    pub(super) fn contains_home_entry(&self, path: &Path, entries: &[&str]) -> bool {
        self.home_variants().any(|home| {
            path_starts_with(path, home)
                && !path_eq(path, home)
                && entries
                    .iter()
                    .any(|entry| path_starts_with(&home.join(entry), path))
        })
    }

    pub(super) fn is_exact_home_entry(&self, path: &Path, entries: &[&str]) -> bool {
        self.home_variants().any(|home| {
            strip_path_prefix(path, home)
                .is_some_and(|rel| entries.iter().any(|entry| path_eq(&rel, Path::new(entry))))
        })
    }
}

fn norm_and_canonical(path: Option<PathBuf>) -> (Option<PathBuf>, Option<PathBuf>) {
    let Some(path) = path else {
        return (None, None);
    };
    let normalized = lexical_normalize(&path);
    let canonical = resolve_physical_path(&normalized);
    (Some(normalized), canonical)
}

pub(super) fn distinct_path_pair<'a>(
    primary: Option<&'a Path>,
    secondary: Option<&'a Path>,
) -> impl Iterator<Item = &'a Path> {
    let second = secondary.filter(|sec| primary.is_none_or(|pri| !path_eq(pri, sec)));
    primary.into_iter().chain(second)
}

fn push_unique_path(list: &mut Vec<PathBuf>, candidate: PathBuf) {
    let canonical = resolve_physical_path(&candidate);
    for path in distinct_path_pair(Some(candidate.as_path()), canonical.as_deref()) {
        if !list.iter().any(|existing| path_eq(existing, path)) {
            list.push(path.to_path_buf());
        }
    }
}
