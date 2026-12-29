//! Environment path cache and shell/tool target resolution (including POSIX
//! symlink-before-`..` physical resolution and explicit variable expansion).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use super::expand::{expand_target, EnvVars};
use super::fs_path::{
    lexical_normalize, path_eq, path_starts_with, resolve_physical_path, resolve_physical_paths,
    strip_path_prefix,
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

    fn vars(&self) -> EnvVars<'_> {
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

    pub(super) fn tmpdir_variants(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.tmpdir.as_deref(), self.canonical_tmpdir.as_deref())
    }

    pub(super) fn brain_variants(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.brain.as_deref(), self.canonical_brain.as_deref())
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

fn norm_and_canonical(path: Option<PathBuf>) -> (Option<PathBuf>, Option<PathBuf>) {
    let Some(path) = path else {
        return (None, None);
    };
    let normalized = lexical_normalize(&path);
    let canonical = resolve_physical_path(&normalized);
    (Some(normalized), canonical)
}

fn distinct_path_pair<'a>(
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

#[derive(Debug, Clone)]
pub(crate) struct ResolvedTarget {
    pub(crate) path: Option<PathBuf>,
    pub(crate) physical_follow: Option<PathBuf>,
    pub(crate) physical_nofollow: Option<PathBuf>,
    pub(crate) symbolic_home_root: bool,
    pub(crate) symbolic_fs_root: bool,
    /// True when raw contained unresolved shell expansions, symlink loops,
    /// unreadable traversal errors, or wildcards outside known safe roots.
    pub(crate) unresolved: bool,
    /// True when shell globs (`*`, `?`, `[`) remained in the path.
    pub(crate) has_glob: bool,
}

impl ResolvedTarget {
    fn empty(unresolved: bool) -> Self {
        Self {
            path: None,
            physical_follow: None,
            physical_nofollow: None,
            symbolic_home_root: false,
            symbolic_fs_root: false,
            unresolved,
            has_glob: false,
        }
    }

    pub(crate) fn follow_paths(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.path.as_deref(), self.physical_follow.as_deref())
    }

    pub(crate) fn delete_paths(&self) -> impl Iterator<Item = &Path> {
        distinct_path_pair(self.path.as_deref(), self.physical_nofollow.as_deref())
    }

    pub(crate) fn physical(&self, follow_final: bool) -> Option<&Path> {
        if follow_final {
            self.physical_follow.as_deref()
        } else {
            self.physical_nofollow.as_deref()
        }
    }
}

/// Resolve a raw shell token against `effective_cwd` and `env` (expanding
/// supported shell variables and marking unresolved expansions as unknown).
pub(crate) fn resolve_target(raw: &str, effective_cwd: &Path, env: &PathEnv) -> ResolvedTarget {
    resolve_inner(raw, effective_cwd, env, true)
}

/// Resolve a tool-call file path (only expands leading `~`, leaving literal
/// `$`-named workspace paths such as TanStack route files untouched).
pub(crate) fn resolve_tool_target(
    raw: &str,
    effective_cwd: &Path,
    env: &PathEnv,
) -> ResolvedTarget {
    resolve_inner(raw, effective_cwd, env, false)
}

fn resolve_inner(
    raw: &str,
    effective_cwd: &Path,
    env: &PathEnv,
    expand_shell: bool,
) -> ResolvedTarget {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return ResolvedTarget::empty(false);
    }
    let (stripped, had_trailing_or_glob) = strip_all_wildcard_suffix(trimmed);
    if is_symbolic_home_root(stripped, env.username.as_deref()) {
        let canon = env.canonical_home.clone().or_else(|| env.home.clone());
        return ResolvedTarget {
            path: env.home.clone(),
            physical_follow: canon.clone(),
            physical_nofollow: canon,
            symbolic_home_root: true,
            symbolic_fs_root: false,
            unresolved: false,
            has_glob: false,
        };
    }
    if is_symbolic_fs_root(stripped) {
        return ResolvedTarget {
            path: Some(PathBuf::from("/")),
            physical_follow: Some(PathBuf::from("/")),
            physical_nofollow: Some(PathBuf::from("/")),
            symbolic_home_root: false,
            symbolic_fs_root: true,
            unresolved: false,
            has_glob: false,
        };
    }
    let is_wild_dot = matches!(stripped, "*" | ".*" | "**" | "*.*" | "?*");
    let effective = if is_wild_dot { "." } else { stripped };
    let (expanded, exp_unresolved) = expand_target(effective, env.vars(), expand_shell);
    if exp_unresolved {
        return ResolvedTarget::empty(true);
    }
    let has_glob = expand_shell && has_glob_meta(expanded.as_ref());
    let expanded_path = Path::new(expanded.as_ref());
    let joined = if expanded_path.is_absolute() {
        expanded_path.to_path_buf()
    } else {
        effective_cwd.join(expanded_path)
    };
    let normalized = lexical_normalize(&joined);
    let follow_on_delete = had_trailing_or_glob
        || is_wild_dot
        || effective == "."
        || effective.ends_with("/.")
        || effective.ends_with("/..");
    // Walk the un-normalized `joined` path so symlinks resolve BEFORE `..`!
    let (physical_follow, physical_nofollow) = resolve_physical_paths(&joined, follow_on_delete);
    let unresolvable = physical_follow.is_none() || physical_nofollow.is_none();
    let symbolic_home_root = matches_any_home(&normalized, env)
        || (follow_on_delete
            && physical_follow
                .as_deref()
                .is_some_and(|phys| matches_any_home(phys, env)));
    let symbolic_fs_root = normalized == Path::new("/")
        || (follow_on_delete && physical_follow.as_deref() == Some(Path::new("/")));
    ResolvedTarget {
        path: Some(normalized),
        physical_follow,
        physical_nofollow,
        symbolic_home_root,
        symbolic_fs_root,
        unresolved: unresolvable,
        has_glob,
    }
}

/// Update `effective_cwd` after a `cd`/`pushd` command without touching the
/// filesystem (lexical resolution only). Returns `None` on unresolved vars.
pub(crate) fn apply_cd(
    arg: Option<&str>,
    effective_cwd: &Path,
    prev_cwd: &Path,
    env: &PathEnv,
) -> Option<PathBuf> {
    match arg {
        None => Some(
            env.home
                .clone()
                .unwrap_or_else(|| effective_cwd.to_path_buf()),
        ),
        Some("-") => Some(prev_cwd.to_path_buf()),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Some(effective_cwd.to_path_buf());
            }
            let (expanded, unresolved) = expand_target(trimmed, env.vars(), true);
            if unresolved {
                return None;
            }
            let path = Path::new(expanded.as_ref());
            let joined = if path.is_absolute() {
                path.to_path_buf()
            } else {
                effective_cwd.join(path)
            };
            Some(lexical_normalize(&joined))
        }
    }
}

fn has_glob_meta(value: &str) -> bool {
    value.bytes().any(|b| matches!(b, b'*' | b'?' | b'['))
}

fn strip_all_wildcard_suffix(mut value: &str) -> (&str, bool) {
    let mut stripped_any = false;
    loop {
        if let Some(rest) = ["/*", "/.*", "/.", "/**", "/*.*", "/?*"]
            .into_iter()
            .find_map(|suffix| value.strip_suffix(suffix))
        {
            stripped_any = true;
            value = if rest.is_empty() { "/" } else { rest };
            continue;
        }
        if value.len() > 1 && value.ends_with('/') {
            stripped_any = true;
            value = value.trim_end_matches('/');
            if value.is_empty() {
                return ("/", true);
            }
            continue;
        }
        return (value, stripped_any);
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

fn matches_any_home(path: &Path, env: &PathEnv) -> bool {
    env.home_variants().any(|home| path_eq(path, home))
}
