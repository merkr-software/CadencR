//! What a provisional worktree held right after its creation, beyond its
//! checkout: every path `git status` lists, ignored files included, with a
//! digest of its content. Removing the worktree deletes all of them, so it is
//! removed only when this inventory is found again exactly: a `.env` the user
//! added or edited (ignored, so absent from a plain `git status`) or a config
//! copy whose content changed keeps it.

use std::path::Path;

use crate::shared::file_digest::{sha256_hex, sha256_regular_file};
use crate::shared::git_cli::run_git_output_background;

/// Larger than any config copy a creation makes: a bigger file is the user's.
const DIGEST_LIMIT: u64 = 16 * 1024 * 1024;

/// The inventory of the worktree at `root`, one `XY path<TAB>digest` line per
/// listed path, in Git's order.
pub(super) async fn inventory(root: &Path) -> Result<Vec<String>, String> {
    let entries = listed(root).await?;
    with_digests(root, entries)
}

/// Whether the worktree at `root` still holds exactly `recorded`. Content is
/// read only when the same number of paths is listed.
pub(super) async fn unchanged(root: &Path, recorded: &[String]) -> Result<bool, String> {
    let entries = listed(root).await?;
    if entries.len() != recorded.len() {
        return Ok(false);
    }
    Ok(with_digests(root, entries)? == recorded)
}

/// `git status` entries (`XY path`), untracked and ignored files listed one by
/// one, paths raw (`-z`, so none is quoted or renamed into two).
async fn listed(root: &Path) -> Result<Vec<String>, String> {
    let output = run_git_output_background(
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=traditional",
            "--no-renames",
        ],
        root,
    )
    .await
    .map_err(|error| format!("listing the worktree's files: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "listing the worktree's files: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
        .map(|entry| String::from_utf8_lossy(entry).into_owned())
        .collect())
}

fn with_digests(root: &Path, entries: Vec<String>) -> Result<Vec<String>, String> {
    entries
        .into_iter()
        .map(|entry| {
            let path = entry.get(3..).unwrap_or_default();
            Ok(format!("{entry}\t{}", digest(&root.join(path))?))
        })
        .collect()
}

/// A digest of what is at `path`: a file's content, a link's target, or its
/// absence (a deleted tracked file).
fn digest(path: &Path) -> Result<String, String> {
    let kind = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata.file_type(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok("absent".into()),
        Err(error) => return Err(format!("reading {}: {error}", path.display())),
    };
    if kind.is_symlink() {
        let target = std::fs::read_link(path)
            .map_err(|error| format!("reading {}: {error}", path.display()))?;
        return Ok(format!(
            "link:{}",
            sha256_hex(target.as_os_str().as_encoded_bytes())
        ));
    }
    if kind.is_dir() {
        // A nested repository, listed as one entry: its content is unknown.
        return Err(format!("{} is a nested repository", path.display()));
    }
    sha256_regular_file(path, DIGEST_LIMIT)
        .map(|(digest, _)| digest)
        .map_err(|error| format!("reading {}: {error}", path.display()))
}
