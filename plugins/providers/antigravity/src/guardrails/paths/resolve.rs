//! Path resolution, lexical normalization, and platform-aware comparison helpers.

use std::borrow::Cow;
use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Process-constant environment paths cached once at connector startup.
#[derive(Debug, Clone)]
pub(crate) struct PathEnv {
    pub(crate) home: Option<PathBuf>,
    pub(crate) canonical_home: Option<PathBuf>,
    pub(crate) tmpdir: Option<PathBuf>,
    pub(crate) brain: Option<PathBuf>,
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
        let canonical_home = home
            .as_deref()
            .and_then(|path| fs::canonicalize(path).ok())
            .map(|path| lexical_normalize(&path));
        let home = home.map(|path| lexical_normalize(&path));
        let username = home
            .as_deref()
            .and_then(Path::file_name)
            .and_then(OsStr::to_str)
            .map(str::to_owned);
        let xdg_data_home = xdg_data_home.map(|path| lexical_normalize(&path));
        let tmpdir = tmpdir.map(|path| lexical_normalize(&path));
        let brain = brain.map(|path| lexical_normalize(&path)).or_else(|| {
            home.as_deref()
                .map(|h| h.join(".gemini/antigravity-cli/brain"))
        });
        let mut env = Self {
            home,
            canonical_home,
            tmpdir,
            brain,
            username,
            cadencr_db_dirs: Vec::new(),
        };
        let mut db_dirs = Vec::new();
        for home in env.home_variants() {
            db_dirs.push(home.join(".cadencr/database"));
            db_dirs.push(home.join(".local/share/cadencr/database"));
        }
        if let Some(xdg) = xdg_data_home.as_deref() {
            db_dirs.push(xdg.join("cadencr/database"));
        }
        env.cadencr_db_dirs = db_dirs;
        env
    }

    pub(super) fn home_variants(&self) -> impl Iterator<Item = &Path> {
        let primary = self.home.as_deref();
        let canonical = self
            .canonical_home
            .as_deref()
            .filter(|canon| primary.is_none_or(|home| !path_eq(home, canon)));
        primary.into_iter().chain(canonical)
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

    pub(super) fn is_exact_home_entry(&self, path: &Path, entries: &[&str]) -> bool {
        self.home_variants().any(|home| {
            strip_path_prefix(path, home)
                .is_some_and(|rel| entries.iter().any(|entry| path_eq(&rel, Path::new(entry))))
        })
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ResolvedTarget {
    pub(crate) path: Option<PathBuf>,
    pub(crate) symbolic_home_root: bool,
    pub(crate) symbolic_fs_root: bool,
}

/// Resolve a raw shell or tool path token against `effective_cwd` and `$HOME`.
pub(crate) fn resolve_target(raw: &str, effective_cwd: &Path, env: &PathEnv) -> ResolvedTarget {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return ResolvedTarget {
            path: None,
            symbolic_home_root: false,
            symbolic_fs_root: false,
        };
    }
    let stripped = strip_all_wildcard_suffix(trimmed);
    if is_symbolic_home_root(stripped, env.username.as_deref()) {
        return ResolvedTarget {
            path: env.home.clone(),
            symbolic_home_root: true,
            symbolic_fs_root: false,
        };
    }
    if is_symbolic_fs_root(stripped) {
        return ResolvedTarget {
            path: Some(PathBuf::from("/")),
            symbolic_home_root: false,
            symbolic_fs_root: true,
        };
    }
    let effective = if matches!(stripped, "*" | ".*" | "**" | "*.*" | "?*") {
        "."
    } else {
        stripped
    };
    let expanded = expand_home_prefix(effective, env);
    let expanded_path = Path::new(expanded.as_ref());
    let joined = if expanded_path.is_absolute() {
        expanded_path.to_path_buf()
    } else {
        effective_cwd.join(expanded_path)
    };
    let normalized = lexical_normalize(&joined);
    ResolvedTarget {
        symbolic_home_root: matches_any_home(&normalized, env),
        symbolic_fs_root: normalized == Path::new("/"),
        path: Some(normalized),
    }
}

/// Update `(effective_cwd, prev_cwd)` after a `cd`/`pushd` command.
pub(crate) fn apply_cd(
    arg: Option<&str>,
    effective_cwd: &Path,
    prev_cwd: &Path,
    env: &PathEnv,
) -> PathBuf {
    match arg {
        None => env
            .home
            .clone()
            .unwrap_or_else(|| effective_cwd.to_path_buf()),
        Some("-") => prev_cwd.to_path_buf(),
        Some(raw) => resolve_target(raw, effective_cwd, env)
            .path
            .unwrap_or_else(|| effective_cwd.to_path_buf()),
    }
}

pub(crate) fn lexical_normalize(path: &Path) -> PathBuf {
    let is_abs = path.is_absolute();
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else if !is_abs {
                    out.push(Component::ParentDir);
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() {
        if is_abs {
            PathBuf::from("/")
        } else {
            PathBuf::from(".")
        }
    } else {
        out
    }
}

/// Platform-aware path prefix check (case-insensitive on macOS APFS).
pub(crate) fn path_starts_with(path: &Path, base: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut p_it = path.components();
        for b_comp in base.components() {
            let Some(p_comp) = p_it.next() else {
                return false;
            };
            if !components_eq_ci(p_comp, b_comp) {
                return false;
            }
        }
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        path.starts_with(base)
    }
}

/// Platform-aware path equality (case-insensitive on macOS APFS).
pub(crate) fn path_eq(a: &Path, b: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        path_starts_with(a, b) && path_starts_with(b, a)
    }
    #[cfg(not(target_os = "macos"))]
    {
        a == b
    }
}

/// Strip `base` from `path` (case-insensitive on macOS APFS), returning the
/// remaining relative components when `path` is equal to or under `base`.
pub(crate) fn strip_path_prefix(path: &Path, base: &Path) -> Option<PathBuf> {
    if !path_starts_with(path, base) {
        return None;
    }
    let skip = base.components().count();
    let mut rel = PathBuf::new();
    for comp in path.components().skip(skip) {
        rel.push(comp.as_os_str());
    }
    Some(rel)
}

#[cfg(target_os = "macos")]
fn components_eq_ci(a: Component<'_>, b: Component<'_>) -> bool {
    match (a.as_os_str().to_str(), b.as_os_str().to_str()) {
        (Some(sa), Some(sb)) => sa.eq_ignore_ascii_case(sb),
        _ => a == b,
    }
}

fn strip_all_wildcard_suffix(mut value: &str) -> &str {
    loop {
        if let Some(rest) = ["/*", "/.*", "/.", "/**", "/*.*", "/?*"]
            .into_iter()
            .find_map(|suffix| value.strip_suffix(suffix))
        {
            value = if rest.is_empty() { "/" } else { rest };
            continue;
        }
        if value.len() > 1 && value.ends_with('/') {
            value = value.trim_end_matches('/');
            if value.is_empty() {
                return "/";
            }
            continue;
        }
        return value;
    }
}

fn is_symbolic_home_root(value: &str, username: Option<&str>) -> bool {
    if matches!(value, "~" | "$HOME" | "${HOME}") {
        return true;
    }
    username.is_some_and(|user| value.strip_prefix('~').is_some_and(|rest| rest == user))
}

fn is_symbolic_fs_root(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|b| b == b'/')
}

fn expand_home_prefix<'a>(value: &'a str, env: &PathEnv) -> Cow<'a, str> {
    let Some(home) = env.home.as_deref().and_then(Path::to_str) else {
        return Cow::Borrowed(value);
    };
    for prefix in ["~/", "$HOME/", "${HOME}/"] {
        if let Some(rest) = value.strip_prefix(prefix) {
            return Cow::Owned(format!("{home}/{rest}"));
        }
    }
    if let Some(user) = env.username.as_deref() {
        if let Some(after_tilde) = value.strip_prefix('~') {
            if let Some(rest) = after_tilde
                .strip_prefix(user)
                .and_then(|s| s.strip_prefix('/'))
            {
                return Cow::Owned(format!("{home}/{rest}"));
            }
        }
    }
    Cow::Borrowed(value)
}

fn matches_any_home(path: &Path, env: &PathEnv) -> bool {
    env.home_variants().any(|home| path_eq(path, home))
}
