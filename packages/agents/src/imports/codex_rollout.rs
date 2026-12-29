//! Codex's saved conversations ("rollouts"):
//! `<codex-home>/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-id>.jsonl`,
//! compressed to `.jsonl.zst` once cold. The first line (`session_meta`)
//! describes the thread; each following one is an event.
//!
//! The files are the source of truth: Codex's own index (`state_*.sqlite`)
//! has a private schema that changes with its versions.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

mod files;
mod header;
mod history;
mod items;
mod transcript;

pub use history::CodexHistory;

pub fn codex_sessions_dir() -> Option<PathBuf> {
    resolve_codex_sessions_dir(std::env::var_os("CODEX_HOME"), dirs::home_dir())
}

fn resolve_codex_sessions_dir(
    codex_home: Option<OsString>,
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    codex_home
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .map(|path| path.join("sessions"))
        .or_else(|| home.map(|path| path.join(".codex").join("sessions")))
}

/// The uncompressed rollouts under `root`, oldest first.
pub fn list_rollout_files(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut out: Vec<PathBuf> = files::rollout_paths(root)?
        .into_iter()
        .filter(|path| !files::is_compressed(path))
        .collect();
    out.sort();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_codex_home_falls_back_to_the_user_home() {
        assert_eq!(
            resolve_codex_sessions_dir(Some(OsString::new()), Some(PathBuf::from("/home/cadencr"))),
            Some(PathBuf::from("/home/cadencr/.codex/sessions"))
        );
    }
}
