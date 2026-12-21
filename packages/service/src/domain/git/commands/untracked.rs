//! Bounded diff synthesis for untracked files, which git itself won't emit,
//! without shipping a multi-MB string to the renderer. It shares its binary
//! heuristic with the line counts of [`super::untracked_lines`], so a file
//! those read is absent from the diff iff it's absent from the stat count.

use std::path::Path;

use crate::domain::git::file_size::{
    bytes_have_binary_marker, BINARY_SNIFF_BYTES, LARGE_FILE_BYTES,
};
use crate::error::AppError;

use super::util::{format_bytes, read_file_prefix};

/// An untracked file deleted between the listing and the read has nothing left
/// to show (`None`); any other read failure is an error, never a file silently
/// left out of the diff or drawn as a binary.
pub(super) fn unless_gone<T>(
    result: std::io::Result<T>,
    path: &Path,
) -> Result<Option<T>, AppError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(AppError::internal(format!(
            "cannot read untracked file {}: {error}",
            path.display()
        ))),
    }
}

/// Untracked entries that are not regular files once symlinks are followed —
/// a link to a directory, a dangling link — have no lines to show, like a
/// binary: `None` for them, and for a file deleted since it was listed.
async fn regular_file_metadata(path: &Path) -> Result<Option<std::fs::Metadata>, AppError> {
    Ok(unless_gone(tokio::fs::metadata(path).await, path)?.filter(|m| m.is_file()))
}

/// Build the synthetic "new file" unified diff for a single untracked file,
/// bounding the cost: a file at or above [`LARGE_FILE_BYTES`] is represented by
/// a short synthetic one-line hunk that names the file and says it's too large
/// to inline, instead of being read fully into memory and expanded to `+`-lines
/// (shipping + JSON-parsing a multi-MB string on the main thread is the exact
/// storm we're avoiding). Binary files are skipped via git's NUL heuristic
/// ([`bytes_have_binary_marker`]) — the same rule the line counts use, so a file
/// they read is absent from the diff iff it's absent from the stat count. Non-UTF-8
/// *text* (no NUL) is decoded lossily and still shown, matching `git diff`.
/// Returns `None` when nothing should be emitted (binary, or deleted since it
/// was listed); an unreadable file is an error.
pub(super) async fn synthesize_untracked_new_file_diff(
    worktree_path: &Path,
    file: &str,
) -> Result<Option<String>, AppError> {
    let full_path = worktree_path.join(file);
    let Some(metadata) = regular_file_metadata(&full_path).await? else {
        return Ok(None);
    };
    if metadata.len() >= LARGE_FILE_BYTES {
        // Sniff the head so a large *binary* file is skipped (as the stats path
        // does) rather than mislabeled as text "too large to display".
        let head = read_file_prefix(&full_path, BINARY_SNIFF_BYTES, Some(metadata.len())).await;
        match unless_gone(head, &full_path)? {
            Some(head) if !bytes_have_binary_marker(&head) => {}
            _ => return Ok(None),
        }
        let size = format_bytes(metadata.len());
        return Ok(Some(format!(
            "diff --git a/{file} b/{file}\nnew file mode 100644\n--- /dev/null\n+++ b/{file}\n@@ -0,0 +1,1 @@\n+(untracked file too large to display inline: {size} — open it from the editor)\n"
        )));
    }

    let Some(bytes) = unless_gone(tokio::fs::read(&full_path).await, &full_path)? else {
        return Ok(None);
    };
    if bytes_have_binary_marker(&bytes) {
        return Ok(None);
    }
    let content = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = content.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    let line_count = lines.len();
    let added_lines: String = lines
        .iter()
        .map(|l| format!("+{l}"))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Some(format!(
        "diff --git a/{file} b/{file}\nnew file mode 100644\n--- /dev/null\n+++ b/{file}\n@@ -0,0 +1,{line_count} @@\n{added_lines}\n"
    )))
}

#[cfg(test)]
mod tests {
    use super::super::untracked_lines::{count_untracked_lines, UntrackedLines};
    use super::*;

    #[tokio::test]
    async fn synthesize_small_untracked_file_inlines_full_content() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("hello.txt"), "line1\nline2\n").unwrap();

        let block = synthesize_untracked_new_file_diff(dir.path(), "hello.txt")
            .await
            .unwrap()
            .expect("small file is synthesized");
        assert!(block.contains("diff --git a/hello.txt b/hello.txt"));
        assert!(block.contains("@@ -0,0 +1,2 @@"));
        assert!(block.contains("+line1"));
        assert!(block.contains("+line2"));
    }

    #[tokio::test]
    async fn synthesize_large_untracked_file_is_capped_not_inlined() {
        let dir = tempfile::tempdir().unwrap();
        // A file comfortably past the large-file threshold.
        let big = "x\n".repeat(LARGE_FILE_BYTES as usize); // ~2x threshold in bytes
        std::fs::write(dir.path().join("big.log"), &big).unwrap();

        let block = synthesize_untracked_new_file_diff(dir.path(), "big.log")
            .await
            .unwrap()
            .expect("large file still appears in the diff");
        // The file is present in the list…
        assert!(block.contains("diff --git a/big.log b/big.log"));
        // …but its content is NOT inlined — the block is a bounded placeholder,
        // not a multi-MB string of `+x` lines.
        assert!(block.contains("too large to display inline"));
        assert!(
            block.len() < LARGE_FILE_BYTES as usize,
            "capped block must be far smaller than the file ({} bytes)",
            block.len()
        );
        assert!(
            !block.contains("+x\n+x"),
            "large content must not be inlined"
        );
    }

    #[tokio::test]
    async fn synthesize_binary_untracked_file_is_skipped() {
        let dir = tempfile::tempdir().unwrap();
        // NUL byte in the head → git's binary heuristic skips it, exactly as the
        // stats path does (binary untracked files aren't inlined or counted).
        std::fs::write(dir.path().join("blob.bin"), [0u8, 159, 146, 150]).unwrap();

        let block = synthesize_untracked_new_file_diff(dir.path(), "blob.bin")
            .await
            .unwrap();
        assert!(block.is_none());
    }

    #[tokio::test]
    async fn non_utf8_untracked_without_nul_has_diff_stats_parity() {
        let dir = tempfile::tempdir().unwrap();
        // Invalid UTF-8 (lone high bytes) but NO NUL: git treats this as text, so
        // it must appear in BOTH the diff and the stat count. Previously the diff
        // path (`read_to_string`) skipped it while the NUL sniff counted it — the
        // two disagreed; now they share one heuristic and can't.
        std::fs::write(
            dir.path().join("latin.txt"),
            [0xE9, 0xE8, b'\n', b'x', b'\n'],
        )
        .unwrap();

        let block = synthesize_untracked_new_file_diff(dir.path(), "latin.txt")
            .await
            .unwrap()
            .expect("non-UTF-8 text file is still synthesized, not skipped");
        assert!(block.contains("diff --git a/latin.txt b/latin.txt"));
        assert!(block.contains("@@ -0,0 +1,2 @@"));

        assert_eq!(
            count_untracked_lines(dir.path(), vec!["latin.txt".into()])
                .await
                .unwrap(),
            [UntrackedLines::Counted(2)],
            "same file must be counted, not skipped — diff/stats parity",
        );
    }

    #[tokio::test]
    async fn synthesize_large_binary_untracked_file_is_skipped() {
        let dir = tempfile::tempdir().unwrap();
        // Past the size threshold AND binary (all-NUL head): must be skipped, not
        // handed a text "too large to display" placeholder — matching stats.
        let big = vec![0u8; LARGE_FILE_BYTES as usize + 10];
        std::fs::write(dir.path().join("big.bin"), &big).unwrap();

        assert!(synthesize_untracked_new_file_diff(dir.path(), "big.bin")
            .await
            .unwrap()
            .is_none());
    }

    /// A file deleted since it was listed, or a link to a directory, has
    /// nothing to show. One that cannot be read fails its diff, where it used
    /// to vanish from it or show as a binary file.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_unreadable_untracked_file_is_an_error_not_a_skip() {
        if !crate::shared::test_dirs::permissions_bind() {
            return;
        }
        use std::os::unix::fs::PermissionsExt as _;

        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            synthesize_untracked_new_file_diff(dir.path(), "gone.txt")
                .await
                .unwrap(),
            None
        );

        std::os::unix::fs::symlink(dir.path(), dir.path().join("dir-link")).unwrap();
        assert_eq!(
            synthesize_untracked_new_file_diff(dir.path(), "dir-link")
                .await
                .unwrap(),
            None
        );

        let locked = dir.path().join("locked.txt");
        std::fs::write(&locked, "secret\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let synthesized = synthesize_untracked_new_file_diff(dir.path(), "locked.txt").await;
        let counted = count_untracked_lines(dir.path(), vec!["locked.txt".into()]).await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(synthesized.is_err(), "{synthesized:?}");
        assert_eq!(counted.unwrap(), [UntrackedLines::Unavailable]);
    }
}
