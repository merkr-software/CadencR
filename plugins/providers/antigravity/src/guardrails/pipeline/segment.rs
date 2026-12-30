//! The command a segment runs once its wrappers are removed.

use std::path::{Path, PathBuf};

use super::super::names::basename;
use super::super::paths::PathEnv;
use super::super::wrappers::{unwrap_command, Unwrapped};

pub(super) struct ResolvedSegment {
    pub(super) exe: String,
    pub(super) args: Vec<String>,
    pub(super) cwd: PathBuf,
    pub(super) unknown_cwd: bool,
    pub(super) has_xargs: bool,
}

pub(super) fn resolve_segment_command(
    words: &[String],
    base_cwd: &Path,
    env: &PathEnv,
) -> Option<ResolvedSegment> {
    let mut owned_words: Option<Vec<String>> = None;
    let mut cwd = base_cwd.to_path_buf();
    let mut unknown_cwd = false;
    let mut has_xargs = false;
    for _ in 0..4 {
        let slice = owned_words.as_deref().unwrap_or(words);
        if slice.iter().any(|w| basename(w) == "xargs") {
            has_xargs = true;
        }
        match unwrap_command(slice, &mut cwd, base_cwd, &mut unknown_cwd, env)? {
            Unwrapped::Command(bin, rest) => {
                return Some(ResolvedSegment {
                    exe: basename(bin).to_owned(),
                    args: rest.to_vec(),
                    cwd,
                    unknown_cwd,
                    has_xargs,
                });
            }
            Unwrapped::OwnedCommand(next) => {
                owned_words = Some(next);
            }
            Unwrapped::Introspection
            | Unwrapped::ShellText(_)
            | Unwrapped::AmbiguousSplit(_)
            | Unwrapped::Ambiguous => {
                return None;
            }
        }
    }
    None
}
