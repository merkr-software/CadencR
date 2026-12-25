//! The Git that background reads run on macOS.
//!
//! Without another Git first in `PATH`, `git` is Apple's `/usr/bin/git`: not
//! Git but a launcher that finds the active developer directory, then starts
//! the Git in it. That costs 5 ms per process, as much as a whole `rev-parse`,
//! and one status refresh runs ten of them. Startup asks `xcrun` once which Git
//! the launcher starts, and background reads start that one.
//!
//! Everything else keeps the launcher: it also exports `SDKROOT` and compiler
//! search paths, which the hooks of a commit or a push may build with.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const APPLE_LAUNCHER: &str = "/usr/bin/git";

static BEHIND_LAUNCHER: OnceLock<Option<PathBuf>> = OnceLock::new();

/// Look behind the launcher (blocking; once per process). Until it has run,
/// background reads go through `PATH` like every other Git.
pub(super) fn detect() {
    BEHIND_LAUNCHER.get_or_init(|| {
        if !cfg!(target_os = "macos") {
            return None;
        }
        let first = cli_discovery::find_on_path("git")?;
        behind_launcher(&first, Path::new(APPLE_LAUNCHER), ask_xcrun)
    });
}

/// The program a background read starts. The Git found at startup goes missing
/// when the developer tools are updated or moved meanwhile: the launcher then
/// takes over again.
pub(super) fn background_git_program() -> OsString {
    match BEHIND_LAUNCHER.get() {
        Some(Some(git)) if git.is_file() => git.clone().into_os_string(),
        _ => OsString::from("git"),
    }
}

/// What `find` answers when `first`, the `git` of the user's `PATH`, is the
/// `launcher` and not a Git of their own.
fn behind_launcher(
    first: &Path,
    launcher: &Path,
    find: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    if first != launcher {
        return None;
    }
    find().filter(|git| git != launcher && git.is_file())
}

/// The Git the launcher would start. A failure is not reported: background
/// reads then keep using the launcher, which reports its own.
fn ask_xcrun() -> Option<PathBuf> {
    let output = std::process::Command::new("/usr/bin/xcrun")
        .args(["--find", "git"])
        .output()
        .ok()?;
    let path = String::from_utf8(output.stdout).ok()?;
    let path = Path::new(path.trim());
    (output.status.success() && path.is_absolute()).then(|| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_launcher_first_in_path_is_looked_behind() {
        let root = tempfile::tempdir().unwrap();
        let [launcher, real, own] = ["launcher", "real", "own"].map(|name| {
            let git = root.path().join(name);
            std::fs::write(&git, "").unwrap();
            git
        });
        let look = |first: &Path, found: Option<&Path>| {
            behind_launcher(first, &launcher, || found.map(Path::to_path_buf))
        };

        assert_eq!(look(&launcher, Some(&real)), Some(real.clone()));
        // The user's own Git comes first: it is the one to run.
        assert_eq!(look(&own, Some(&real)), None);
        assert_eq!(look(&launcher, None), None);
        assert_eq!(look(&launcher, Some(&launcher)), None);
        assert_eq!(look(&launcher, Some(&root.path().join("gone"))), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_git_behind_apples_launcher_is_the_one_it_starts() {
        let Some(git) = behind_launcher(
            Path::new(APPLE_LAUNCHER),
            Path::new(APPLE_LAUNCHER),
            ask_xcrun,
        ) else {
            return; // No developer tools on this Mac.
        };
        let exec_path = |program: &Path| {
            let output = std::process::Command::new(program)
                .arg("--exec-path")
                .output()
                .unwrap();
            String::from_utf8(output.stdout).unwrap()
        };
        assert_eq!(exec_path(&git), exec_path(Path::new(APPLE_LAUNCHER)));
    }
}
