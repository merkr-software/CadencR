//! Line counts of untracked files, which `git diff --numstat` never covers.
//! The stat total and the file lists both need them, on every working-tree
//! refresh, so one pass reads a bounded number of files and bytes: a folder of
//! generated data left untracked must not cost gigabytes of reads each time.

use std::io::Read;
use std::path::Path;

use crate::domain::git::file_size::{bytes_have_binary_marker, BINARY_SNIFF_BYTES};
use crate::error::AppError;

use super::untracked::unless_gone;

/// What one pass may read. Files past it keep an unknown count, which the
/// interface already shows as a partial total.
#[derive(Clone, Copy)]
struct CountBudget {
    files: usize,
    bytes: u64,
}

const COUNT_BUDGET: CountBudget = CountBudget {
    files: 2_000,
    bytes: 64 * 1024 * 1024,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum UntrackedLines {
    Counted(u32),
    /// Nothing to count, exactly when the diff has nothing to show: a binary,
    /// not a regular file, or deleted since it was listed.
    Skipped,
    /// Unreadable, or past the budget of the pass.
    Unavailable,
}

/// Count the lines of `paths` (relative to `root`), in order. The whole pass
/// is one blocking task: a hop per file cost more than reading the file.
pub(super) async fn count_untracked_lines(
    root: &Path,
    paths: Vec<String>,
) -> Result<Vec<UntrackedLines>, AppError> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let root = root.to_path_buf();
    tokio::task::spawn_blocking(move || count_within(&root, &paths, COUNT_BUDGET))
        .await
        .map_err(|error| AppError::internal(format!("untracked line count failed: {error}")))
}

fn count_within(root: &Path, paths: &[String], budget: CountBudget) -> Vec<UntrackedLines> {
    let mut remaining = budget.bytes;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut counts: Vec<_> = paths
        .iter()
        .take(budget.files)
        .map(|path| {
            count_file(&root.join(path), &mut remaining, &mut buffer).unwrap_or_else(|error| {
                tracing::warn!(%error, "untracked file line count unavailable");
                UntrackedLines::Unavailable
            })
        })
        .collect();
    counts.resize(paths.len(), UntrackedLines::Unavailable);
    counts
}

fn count_file(
    path: &Path,
    remaining: &mut u64,
    buffer: &mut [u8],
) -> Result<UntrackedLines, AppError> {
    let metadata = unless_gone(std::fs::metadata(path), path)?.filter(|m| m.is_file());
    let Some(size) = metadata.map(|metadata| metadata.len()) else {
        return Ok(UntrackedLines::Skipped);
    };
    let counted = unless_gone(count_lines(path, size, *remaining, buffer), path)?;
    if matches!(counted, Some(UntrackedLines::Counted(_))) {
        *remaining = remaining.saturating_sub(size);
    }
    Ok(counted.unwrap_or(UntrackedLines::Skipped))
}

/// Newlines plus a final unterminated line, read in chunks. The first one is
/// short: it only says whether the file is binary, before its size is held
/// against the budget, so a large video stays a skipped binary rather than an
/// unknown count.
fn count_lines(
    path: &Path,
    size: u64,
    remaining: u64,
    buffer: &mut [u8],
) -> std::io::Result<UntrackedLines> {
    // A log still being written is read up to the size it was listed with.
    let mut file = std::fs::File::open(path)?.take(size);
    let mut lines: u32 = 0;
    let mut last_byte = b'\n';
    let mut first = true;
    loop {
        let wanted = if first {
            BINARY_SNIFF_BYTES
        } else {
            buffer.len()
        };
        let read = match file.read(&mut buffer[..wanted]) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let chunk = &buffer[..read];
        if first {
            if bytes_have_binary_marker(chunk) {
                return Ok(UntrackedLines::Skipped);
            }
            if size > remaining {
                return Ok(UntrackedLines::Unavailable);
            }
            first = false;
        }
        lines += chunk.iter().filter(|&&byte| byte == b'\n').count() as u32;
        last_byte = chunk[read - 1];
    }
    // A final line with no trailing newline still counts (matches `lines()`).
    Ok(UntrackedLines::Counted(
        lines + u32::from(last_byte != b'\n'),
    ))
}

#[cfg(test)]
mod tests {
    use super::UntrackedLines::{Counted, Skipped, Unavailable};
    use super::*;

    const GENEROUS: CountBudget = CountBudget {
        files: 100,
        bytes: 1024 * 1024,
    };

    fn count(root: &Path, names: &[&str], budget: CountBudget) -> Vec<UntrackedLines> {
        let paths: Vec<String> = names.iter().map(ToString::to_string).collect();
        count_within(root, &paths, budget)
    }

    #[test]
    fn counts_match_lines_semantics() {
        let dir = tempfile::tempdir().unwrap();
        let cases = [
            ("trailing.txt", "a\nb\n".to_string(), 2), // trailing newline: 2 lines
            ("no_trailing.txt", "a\nb".into(), 2),     // final unterminated line counts
            ("single.txt", "a".into(), 1),             // one line, no newline
            ("just_newline.txt", "\n".into(), 1),      // one (empty) line
            ("empty.txt", String::new(), 0),           // empty file: 0
            // Larger than the read buffer, to count across chunks.
            ("many.txt", "x\n".repeat(100_000), 100_000),
        ];
        for (name, content, expected) in cases {
            std::fs::write(dir.path().join(name), &content).unwrap();
            assert_eq!(
                count(dir.path(), &[name], GENEROUS),
                [Counted(expected)],
                "line count for {name:?}"
            );
        }
    }

    /// Binaries are skipped by git's NUL heuristic, whatever their size: a
    /// large one never turns the total into a partial one.
    #[test]
    fn binaries_are_skipped_even_past_the_budget() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("small.bin"), b"abc\0def\n").unwrap();
        std::fs::write(dir.path().join("large.bin"), vec![0u8; 200_000]).unwrap();
        let tight = CountBudget {
            files: 100,
            bytes: 10,
        };
        assert_eq!(
            count(dir.path(), &["small.bin", "large.bin"], tight),
            [Skipped, Skipped]
        );
    }

    /// A pass stops reading at its byte budget and its file budget. A file too
    /// large for what is left does not hide the smaller ones after it.
    #[test]
    fn files_past_the_budget_keep_an_unknown_count() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("huge.csv"), "row\n".repeat(1_000)).unwrap();
        for name in ["a.txt", "b.txt", "c.txt"] {
            std::fs::write(dir.path().join(name), "one\ntwo\n").unwrap();
        }
        let budget = CountBudget {
            files: 3,
            bytes: 100,
        };
        assert_eq!(
            count(dir.path(), &["a.txt", "huge.csv", "b.txt", "c.txt"], budget),
            [Counted(2), Unavailable, Counted(2), Unavailable]
        );
    }

    #[tokio::test]
    async fn a_missing_file_is_skipped_and_an_unreadable_one_is_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        std::fs::create_dir(dir.path().join("folder")).unwrap();
        let mut names = vec!["gone.txt".to_string(), "folder".into(), "a.txt".into()];
        let mut expected = vec![Skipped, Skipped, Counted(1)];
        #[cfg(unix)]
        {
            // A symlink loop makes metadata fail consistently, even under root.
            std::os::unix::fs::symlink("loop", dir.path().join("loop")).unwrap();
            names.push("loop".into());
            expected.push(Unavailable);
        }
        assert_eq!(
            count_untracked_lines(dir.path(), names).await.unwrap(),
            expected
        );
    }
}
