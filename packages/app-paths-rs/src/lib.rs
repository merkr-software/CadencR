//! Cadencr's per-user data, config, and cache locations.
//!
//! On Linux we follow the XDG Base Directory spec — packagers, distros, and
//! sandbox tooling all expect `$XDG_DATA_HOME` / `$XDG_CONFIG_HOME` /
//! `$XDG_CACHE_HOME` (with the standard `~/.local/share`, `~/.config`,
//! `~/.cache` fallbacks). The `dirs` crate already returns those.
//!
//! On macOS we deliberately keep the legacy `~/.cadencr/...` layout for
//! **data** (database, worktrees) so existing installs, backup tooling, and
//! the `db` skill keep working with no migration. `dirs::data_dir()` on
//! macOS returns `~/Library/Application Support`, which is not where
//! Cadencr has ever stored its files, so we override the macOS branch here.
//!
//! `config` and `cache` are namespaced under `~/.cadencr/config` and
//! `~/.cadencr/cache` on macOS so they never collide with each other or
//! with `data`. If everything pointed at the same directory, a future
//! caller doing `config_dir().join("state.json")` and
//! `cache_dir().join("state.json")` would silently corrupt data on macOS
//! while behaving correctly on Linux.
//!
//! Every Cadencr callsite that needs a Cadencr-owned path on disk should go
//! through this module rather than building paths from `dirs::home_dir()` —
//! that's the single seam that keeps Linux and macOS behaviour in sync.
//!
//! Mirrored by `packages/desktop/electron/main/app-paths.ts`; the two MUST
//! agree because the Electron main process resolves the database path and
//! passes it to the spawned Rust sidecar. The service re-exports this crate as
//! `shared::app_paths`; the `cadencr` CLI uses it to start the same service
//! headless against the same database and settings.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const APP_DIRNAME: &str = "cadencr";
const MACOS_LEGACY_DIRNAME: &str = ".cadencr";

#[derive(Clone, Copy)]
enum Kind {
    Data,
    Config,
    Cache,
}

#[derive(Debug, PartialEq)]
struct Roots {
    data: PathBuf,
    config: PathBuf,
    cache: PathBuf,
}

impl Roots {
    fn resolve() -> Result<Self, String> {
        Ok(Self {
            data: resolve_from_env(Kind::Data)?,
            config: resolve_from_env(Kind::Config)?,
            cache: resolve_from_env(Kind::Cache)?,
        })
    }

    /// Every root inside one directory, in the macOS layout: data at the root,
    /// `config/` and `cache/` beneath it.
    fn under(root: &Path) -> Self {
        Self {
            data: root.to_path_buf(),
            config: root.join("config"),
            cache: root.join("cache"),
        }
    }

    fn get(&self, kind: Kind) -> PathBuf {
        match kind {
            Kind::Data => self.data.clone(),
            Kind::Config => self.config.clone(),
            Kind::Cache => self.cache.clone(),
        }
    }
}

static PINNED_ROOTS: OnceLock<Roots> = OnceLock::new();

/// Freeze the roots from the environment the desktop app launched us with.
/// `main` calls this before login-shell hydration, which may import `XDG_*`
/// values the desktop session lacks: Electron picked the database from the
/// launch env, so worktrees, credentials and plugins must resolve from it too.
/// Spawned agents still get the shell's `XDG_*` for their own config.
///
/// `data_root` (the service's `--data-dir`) replaces every root with one
/// directory instead, without touching `HOME`: a QA or test service then keeps
/// worktrees, LSP servers, forge and remote credentials out of the user's real
/// data while agent CLIs still find their own login under the real `HOME`.
pub fn pin_roots(data_root: Option<&Path>) -> Result<(), String> {
    let roots = match data_root {
        Some(root) if root.is_absolute() => Roots::under(root),
        Some(root) => return Err(format!("data dir must be absolute: {}", root.display())),
        None => Roots::resolve()?,
    };
    let _ = PINNED_ROOTS.set(roots);
    Ok(())
}

/// Root directory for Cadencr's persistent user data (database, worktrees).
///
/// Linux: `$XDG_DATA_HOME/cadencr` (default `~/.local/share/cadencr`).
/// macOS: `~/.cadencr`.
pub fn data_dir() -> Result<PathBuf, String> {
    resolve(Kind::Data)
}

/// Root directory for Cadencr's user-editable configuration.
///
/// Linux: `$XDG_CONFIG_HOME/cadencr` (default `~/.config/cadencr`).
/// macOS: `~/.cadencr/config`.
pub fn config_dir() -> Result<PathBuf, String> {
    resolve(Kind::Config)
}

/// Root directory for Cadencr's regeneratable cache data (logs, temp files).
///
/// Linux: `$XDG_CACHE_HOME/cadencr` (default `~/.cache/cadencr`).
/// macOS: `~/.cadencr/cache`.
pub fn cache_dir() -> Result<PathBuf, String> {
    resolve(Kind::Cache)
}

/// Full path to the production SQLite database file. The Electron main process
/// and `cadencr serve` both resolve it and pass it to the service via
/// `--db-path`.
pub fn database_path() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("database").join("cadencr.db"))
}

/// Root directory for Cadencr-managed git worktrees.
pub fn worktrees_dir() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("worktrees"))
}

/// Root directory for repositories Cadencr clones on demand, one folder per
/// normalized remote identity (see [`project_clone_dir`]).
///
/// Linux: `$XDG_DATA_HOME/cadencr/projects` (default
/// `~/.local/share/cadencr/projects`).
/// macOS: `~/.cadencr/projects`.
pub fn projects_dir() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("projects"))
}

/// Where the repository with normalized identity `host/owner/repo` is cloned:
/// `<projects_dir>/<host>/<owner…>/<repo>`. Nested groups become nested
/// folders. Every segment must be a plain name: an empty, `.` or `..`
/// segment, or one holding a backslash or NUL, is refused so an identity can
/// never point outside [`projects_dir`].
pub fn project_clone_dir(identity: &str) -> Result<PathBuf, String> {
    clone_dir_under(&projects_dir()?, identity)
}

/// [`project_clone_dir`] under another root (tests, or a caller that already
/// resolved [`projects_dir`]).
pub fn clone_dir_under(root: &Path, identity: &str) -> Result<PathBuf, String> {
    let segments: Vec<&str> = identity.split('/').collect();
    if segments.len() < 2 {
        return Err(format!(
            "identity {identity:?} needs a host and a repository"
        ));
    }
    let mut dir = root.to_path_buf();
    for segment in segments {
        let plain = !segment.is_empty()
            && segment != "."
            && segment != ".."
            && !segment.contains(['\\', '\0']);
        if !plain {
            return Err(format!(
                "identity {identity:?} has an invalid segment {segment:?}"
            ));
        }
        dir.push(segment);
    }
    Ok(dir)
}

/// Directory holding the JSON settings files, as the desktop app passes it to
/// the service via `--settings-dir`.
///
/// Linux: `$XDG_CONFIG_HOME/cadencr/settings`.
/// macOS: `~/.cadencr/settings`, beside the legacy database directory.
pub fn settings_dir() -> Result<PathBuf, String> {
    if cfg!(target_os = "macos") {
        return Ok(data_dir()?.join("settings"));
    }
    Ok(config_dir()?.join("settings"))
}

/// Directory for files that describe running Cadencr processes (such as the
/// headless service's connection file). Lives under data so it follows the
/// database it describes.
pub fn run_dir() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("run"))
}

/// Root directory for service / app log files: the service's `service.log`
/// and the desktop's renderer diagnostics.
///
/// Linux: `$XDG_CACHE_HOME/cadencr/logs` (default `~/.cache/cadencr/logs`).
/// macOS: `~/.cadencr/cache/logs`.
pub fn logs_dir() -> Result<PathBuf, String> {
    Ok(cache_dir()?.join("logs"))
}

fn resolve(kind: Kind) -> Result<PathBuf, String> {
    resolve_pinned(PINNED_ROOTS.get(), kind)
}

fn resolve_pinned(pinned: Option<&Roots>, kind: Kind) -> Result<PathBuf, String> {
    match pinned {
        Some(roots) => Ok(roots.get(kind)),
        None => resolve_from_env(kind),
    }
}

fn resolve_from_env(kind: Kind) -> Result<PathBuf, String> {
    if cfg!(target_os = "macos") {
        let home =
            dirs::home_dir().ok_or_else(|| "Could not determine home directory".to_string())?;
        // Data stays at the legacy root — moving it would orphan every existing
        // macOS user's database and worktrees. Config/cache live under
        // dedicated subroots so they can never collide with each other or with
        // `data/`.
        return Ok(Roots::under(&home.join(MACOS_LEGACY_DIRNAME)).get(kind));
    }
    let (root, label) = match kind {
        Kind::Data => (dirs::data_dir(), "data"),
        Kind::Config => (dirs::config_dir(), "config"),
        Kind::Cache => (dirs::cache_dir(), "cache"),
    };
    root.ok_or_else(|| format!("Could not determine XDG {label} directory"))
        .map(|p| p.join(APP_DIRNAME))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Linux env-var assertions mutate process-wide env, so all tests in this
    // module that touch `$HOME` / `$XDG_*` serialize on this lock. Gated to
    // Linux because it has no consumers on other platforms.
    #[cfg(target_os = "linux")]
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_data_stays_at_legacy_root_but_config_and_cache_are_namespaced() {
        let home = dirs::home_dir().unwrap();
        let legacy = home.join(MACOS_LEGACY_DIRNAME);
        // Data lives at the legacy root — existing installs depend on this.
        assert_eq!(data_dir().unwrap(), legacy);
        assert_eq!(
            database_path().unwrap(),
            legacy.join("database").join("cadencr.db")
        );
        assert_eq!(worktrees_dir().unwrap(), legacy.join("worktrees"));
        // Config and cache get their own subroots so callers can use the
        // same filename in both without colliding.
        assert_eq!(config_dir().unwrap(), legacy.join("config"));
        assert_eq!(cache_dir().unwrap(), legacy.join("cache"));
        assert_eq!(logs_dir().unwrap(), legacy.join("cache").join("logs"));
        assert_eq!(settings_dir().unwrap(), legacy.join("settings"));
        assert_eq!(run_dir().unwrap(), legacy.join("run"));
        assert_eq!(projects_dir().unwrap(), legacy.join("projects"));
        assert_eq!(
            project_clone_dir("github.com/o/r").unwrap(),
            legacy
                .join("projects")
                .join("github.com")
                .join("o")
                .join("r")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_data_dir_honors_xdg_data_home() {
        let _g = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let xdg = tempfile::tempdir().unwrap();
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::set_var("XDG_DATA_HOME", xdg.path());
        assert_eq!(data_dir().unwrap(), xdg.path().join("cadencr"));
        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_settings_dir_follows_xdg_config_home_like_the_desktop() {
        let _g = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let xdg = tempfile::tempdir().unwrap();
        let prev = std::env::var_os("XDG_CONFIG_HOME");
        std::env::set_var("XDG_CONFIG_HOME", xdg.path());
        assert_eq!(
            settings_dir().unwrap(),
            xdg.path().join("cadencr").join("settings")
        );
        match prev {
            Some(v) => std::env::set_var("XDG_CONFIG_HOME", v),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_logs_dir_follows_xdg_cache_home_then_falls_back_to_dot_cache() {
        let _g = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let xdg = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let prev_xdg = std::env::var_os("XDG_CACHE_HOME");
        let prev_home = std::env::var_os("HOME");
        std::env::set_var("XDG_CACHE_HOME", xdg.path());
        assert_eq!(logs_dir().unwrap(), xdg.path().join("cadencr").join("logs"));
        std::env::remove_var("XDG_CACHE_HOME");
        std::env::set_var("HOME", home.path());
        assert_eq!(
            logs_dir().unwrap(),
            home.path().join(".cache").join("cadencr").join("logs")
        );
        match prev_xdg {
            Some(v) => std::env::set_var("XDG_CACHE_HOME", v),
            None => std::env::remove_var("XDG_CACHE_HOME"),
        }
        match prev_home {
            Some(v) => std::env::set_var("HOME", v),
            None => std::env::remove_var("HOME"),
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn pinned_roots_ignore_xdg_changes_made_after_pinning() {
        let _g = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let launch = tempfile::tempdir().unwrap();
        let shell = tempfile::tempdir().unwrap();
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::set_var("XDG_DATA_HOME", launch.path());
        let pinned = Roots::resolve().unwrap();
        // Login-shell hydration exports a different root afterwards.
        std::env::set_var("XDG_DATA_HOME", shell.path());

        assert_eq!(
            resolve_pinned(Some(&pinned), Kind::Data).unwrap(),
            launch.path().join("cadencr")
        );
        assert_eq!(
            resolve_pinned(None, Kind::Data).unwrap(),
            shell.path().join("cadencr")
        );
        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
    }

    #[test]
    fn clone_dirs_nest_host_owner_and_repo_under_the_root() {
        let root = Path::new("/data/projects");
        assert_eq!(
            clone_dir_under(root, "github.com/owner/repo").unwrap(),
            PathBuf::from("/data/projects/github.com/owner/repo")
        );
        assert_eq!(
            clone_dir_under(root, "gitlab.com/group/sub/repo").unwrap(),
            PathBuf::from("/data/projects/gitlab.com/group/sub/repo")
        );
        assert_eq!(
            clone_dir_under(root, "host/repo").unwrap(),
            PathBuf::from("/data/projects/host/repo")
        );
    }

    #[test]
    fn clone_dirs_never_leave_the_root() {
        let root = Path::new("/data/projects");
        for identity in [
            "",
            "repo",
            "host//repo",
            "host/../../etc",
            "host/./repo",
            "/abs/repo",
            "host/repo/",
            "host/a\\b",
            "host/a\0b",
        ] {
            assert!(clone_dir_under(root, identity).is_err(), "{identity:?}");
        }
    }

    #[test]
    fn a_data_root_holds_the_clone_dirs() {
        let roots = Roots::under(Path::new("/qa/run/data"));
        let root = resolve_pinned(Some(&roots), Kind::Data)
            .unwrap()
            .join("projects");
        assert_eq!(
            clone_dir_under(&root, "github.com/o/r").unwrap(),
            PathBuf::from("/qa/run/data/projects/github.com/o/r")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_clone_dirs_follow_xdg_data_home() {
        let _g = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let xdg = tempfile::tempdir().unwrap();
        let prev = std::env::var_os("XDG_DATA_HOME");
        std::env::set_var("XDG_DATA_HOME", xdg.path());
        assert_eq!(
            project_clone_dir("github.com/o/r").unwrap(),
            xdg.path()
                .join("cadencr")
                .join("projects")
                .join("github.com")
                .join("o")
                .join("r")
        );
        match prev {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
    }

    #[test]
    fn pinned_roots_answer_every_kind() {
        let roots = Roots {
            data: PathBuf::from("/d"),
            config: PathBuf::from("/c"),
            cache: PathBuf::from("/k"),
        };
        assert_eq!(
            resolve_pinned(Some(&roots), Kind::Data).unwrap(),
            PathBuf::from("/d")
        );
        assert_eq!(
            resolve_pinned(Some(&roots), Kind::Config).unwrap(),
            PathBuf::from("/c")
        );
        assert_eq!(
            resolve_pinned(Some(&roots), Kind::Cache).unwrap(),
            PathBuf::from("/k")
        );
    }

    #[test]
    fn a_data_root_holds_every_kind_in_the_macos_layout() {
        let roots = Roots::under(Path::new("/qa/run/data"));
        assert_eq!(roots.data, PathBuf::from("/qa/run/data"));
        assert_eq!(roots.config, PathBuf::from("/qa/run/data/config"));
        assert_eq!(roots.cache, PathBuf::from("/qa/run/data/cache"));
        assert_eq!(
            resolve_pinned(Some(&roots), Kind::Data)
                .unwrap()
                .join("lsp-marketplace"),
            PathBuf::from("/qa/run/data/lsp-marketplace")
        );
    }

    #[test]
    fn a_relative_data_root_is_refused() {
        // Refused before anything is pinned, so no other test sees it.
        assert!(pin_roots(Some(Path::new("relative/data"))).is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_data_dir_falls_back_to_local_share() {
        let _g = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let home = tempfile::tempdir().unwrap();
        let prev_xdg = std::env::var_os("XDG_DATA_HOME");
        let prev_home = std::env::var_os("HOME");
        std::env::remove_var("XDG_DATA_HOME");
        std::env::set_var("HOME", home.path());
        assert_eq!(
            data_dir().unwrap(),
            home.path().join(".local").join("share").join("cadencr")
        );
        match prev_xdg {
            Some(v) => std::env::set_var("XDG_DATA_HOME", v),
            None => std::env::remove_var("XDG_DATA_HOME"),
        }
        match prev_home {
            Some(v) => std::env::set_var("HOME", v),
            None => std::env::remove_var("HOME"),
        }
    }
}
