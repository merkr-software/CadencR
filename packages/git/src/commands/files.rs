//! File-content fetchers used by the diff viewer.

use std::path::Path;

use crate::error::AppError;
use crate::file_size::MAX_SINGLE_FILE_SIDE_BYTES;

use super::diff_side::read_side;

/// Get exact file bytes at a ref, or from the working tree when `ref_spec` is
/// `None`. This never applies UTF-8 conversion. A path the side does not hold
/// is `NotFound`.
pub async fn get_file_bytes(
    worktree_path: &Path,
    file_path: &str,
    ref_spec: Option<&str>,
    max_bytes: usize,
) -> Result<Vec<u8>, AppError> {
    read_side(worktree_path, file_path, ref_spec, max_bytes)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("{file_path} not found")))
}

/// One side of a file diff: the bytes at `ref_spec` (the working tree when
/// `None`), or `None` when that side has no such file — the file was added or
/// deleted. Every other failure is an error: a ref that does not resolve or a
/// Git read that fails must never pass for an added or deleted file.
pub async fn get_diff_side_bytes(
    worktree_path: &Path,
    file_path: &str,
    ref_spec: Option<&str>,
) -> Result<Option<Vec<u8>>, AppError> {
    read_side(
        worktree_path,
        file_path,
        ref_spec,
        MAX_SINGLE_FILE_SIDE_BYTES,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(args: &[&str], cwd: &Path) {
        let status = Command::new("git")
            .args(args)
            .current_dir(cwd)
            .status()
            .expect("git available");
        assert!(status.success(), "git {args:?} failed");
    }

    #[tokio::test]
    async fn get_file_bytes_preserves_binary_data_from_ref_and_worktree() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        git(&["init", "-q", "-b", "main"], root);
        git(&["config", "user.email", "test@example.com"], root);
        git(&["config", "user.name", "Test"], root);
        git(&["config", "commit.gpgsign", "false"], root);

        let committed = b"\x89PNG\r\n\x1a\n\0committed";
        let working = b"\x89PNG\r\n\x1a\n\0working";
        std::fs::write(root.join("image.png"), committed).unwrap();
        git(&["add", "image.png"], root);
        git(&["commit", "-q", "-m", "add image"], root);
        std::fs::write(root.join("image.png"), working).unwrap();

        assert_eq!(
            get_file_bytes(root, "image.png", Some("HEAD"), usize::MAX)
                .await
                .unwrap(),
            committed
        );
        assert_eq!(
            get_file_bytes(root, "image.png", None, usize::MAX)
                .await
                .unwrap(),
            working
        );
    }

    #[tokio::test]
    async fn get_file_bytes_rejects_oversized_ref_and_worktree_before_reading() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        git(&["init", "-q", "-b", "main"], root);
        git(&["config", "user.email", "test@example.com"], root);
        git(&["config", "user.name", "Test"], root);
        git(&["config", "commit.gpgsign", "false"], root);
        std::fs::write(root.join("image.png"), b"1234").unwrap();
        git(&["add", "image.png"], root);
        git(&["commit", "-q", "-m", "add image"], root);

        for reference in [Some("HEAD"), None] {
            let error = get_file_bytes(root, "image.png", reference, 3)
                .await
                .unwrap_err();
            assert!(
                matches!(
                    error,
                    AppError::Coded {
                        status: axum::http::StatusCode::PAYLOAD_TOO_LARGE,
                        code: super::super::diff_side::FILE_TOO_LARGE,
                        ..
                    }
                ),
                "{error:?}"
            );
        }
    }

    fn committed_repo() -> tempfile::TempDir {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        git(&["init", "-q", "-b", "main"], root);
        git(&["config", "user.email", "test@example.com"], root);
        git(&["config", "user.name", "Test"], root);
        git(&["config", "commit.gpgsign", "false"], root);
        std::fs::write(root.join("kept.txt"), "kept\n").unwrap();
        git(&["add", "kept.txt"], root);
        git(&["commit", "-q", "-m", "root"], root);
        tmp
    }

    /// Only a side whose tree (or working tree) lacks the file reads as an
    /// addition or deletion. A ref that does not resolve used to read the
    /// same way, turning a Git failure into a whole-file add/delete diff.
    #[tokio::test]
    async fn diff_sides_tell_an_absent_file_from_a_failed_read() {
        let tmp = committed_repo();
        let root = tmp.path();

        let kept = get_diff_side_bytes(root, "kept.txt", Some("HEAD")).await;
        assert_eq!(kept.unwrap().as_deref(), Some(&b"kept\n"[..]));
        assert_eq!(
            get_diff_side_bytes(root, "new.txt", Some("HEAD"))
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            get_diff_side_bytes(root, "gone.txt", None).await.unwrap(),
            None
        );

        assert!(get_diff_side_bytes(root, "kept.txt", Some("missing"))
            .await
            .is_err());
    }

    /// An unreadable working-tree file is a failure, not a deleted file.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_unreadable_worktree_file_is_not_a_deletion() {
        if !crate::shared::test_dirs::permissions_bind() {
            return;
        }
        use std::os::unix::fs::PermissionsExt as _;

        let tmp = committed_repo();
        let root = tmp.path();
        let locked = root.join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::write(locked.join("secret.txt"), "x").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let result = get_diff_side_bytes(root, "locked/secret.txt", None).await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(result.is_err(), "{result:?}");
    }

    /// The parent of a root commit and the `HEAD` of an unborn branch stand
    /// for the empty tree: every file is an addition there, not a failed read.
    #[tokio::test]
    async fn a_root_commit_and_an_unborn_branch_read_as_empty_bases() {
        let tmp = committed_repo();
        let root = tmp.path();
        assert_eq!(
            get_diff_side_bytes(root, "kept.txt", Some("HEAD^"))
                .await
                .unwrap(),
            None
        );
        assert!(get_diff_side_bytes(root, "kept.txt", Some("missing^"))
            .await
            .is_err());

        let unborn = tempfile::tempdir().expect("tempdir");
        git(&["init", "-q"], unborn.path());
        std::fs::write(unborn.path().join("draft.txt"), "x").unwrap();
        assert_eq!(
            get_diff_side_bytes(unborn.path(), "draft.txt", Some("HEAD"))
                .await
                .unwrap(),
            None
        );
    }
}
