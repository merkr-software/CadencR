//! Whether a checkout is still where a prewarm saw it, checked on a first
//! prompt's critical path. Starting Git costs about 10 ms there; when the
//! branch and its tip are plain files, reading them is enough.

use std::path::Path;

use super::head_state;

/// Whether `dir` still has `recorded` (a [`head_state`]) checked out. Only a
/// match read from the files Git itself reads first is trusted; anything else
/// (a mismatch, packed or reftable refs, a detached `HEAD`, a linked checkout,
/// a symbolic branch) is asked of Git.
pub async fn head_state_is(dir: &Path, recorded: &str) -> Result<bool, String> {
    if loose_head_matches(dir, recorded).await {
        return Ok(true);
    }
    Ok(head_state(dir).await? == recorded)
}

/// `recorded` is `<commit>\nrefs/heads/<branch>`; it matches when `.git/HEAD`
/// names that branch and the branch's loose ref, which Git prefers over
/// packed refs, holds that commit.
async fn loose_head_matches(dir: &Path, recorded: &str) -> bool {
    let mut lines = recorded.lines();
    let (Some(commit), Some(branch), None) = (lines.next(), lines.next(), lines.next()) else {
        return false;
    };
    if !branch.starts_with("refs/heads/") || commit.is_empty() {
        return false;
    }
    let git_dir = dir.join(".git");
    // A missing or unreadable file only means Git is asked instead.
    let Ok(head) = tokio::fs::read_to_string(git_dir.join("HEAD")).await else {
        return false;
    };
    if head.trim_end() != format!("ref: {branch}") {
        return false;
    }
    let Ok(tip) = tokio::fs::read_to_string(git_dir.join(branch)).await else {
        return false;
    };
    tip.trim_end() == commit
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        git(path, &["init", "-q", "-b", "main"]);
        for args in [
            ["config", "user.email", "qa@example.com"],
            ["config", "user.name", "QA"],
        ] {
            git(path, &args);
        }
        git(path, &["commit", "-q", "--allow-empty", "-m", "one"]);
        dir
    }

    #[tokio::test]
    async fn an_unmoved_checkout_matches_from_its_files() {
        let dir = repo();
        let recorded = head_state(dir.path()).await.unwrap();
        assert!(loose_head_matches(dir.path(), &recorded).await);
        assert!(head_state_is(dir.path(), &recorded).await.unwrap());
    }

    #[tokio::test]
    async fn a_new_commit_or_another_branch_is_a_move() {
        let dir = repo();
        let recorded = head_state(dir.path()).await.unwrap();
        git(dir.path(), &["commit", "-q", "--allow-empty", "-m", "two"]);
        assert!(!head_state_is(dir.path(), &recorded).await.unwrap());

        let recorded = head_state(dir.path()).await.unwrap();
        git(dir.path(), &["switch", "-q", "-c", "other"]);
        assert!(!head_state_is(dir.path(), &recorded).await.unwrap());
    }

    /// Packed refs have no loose file to read: Git answers, and still says
    /// the checkout has not moved.
    #[tokio::test]
    async fn packed_refs_are_left_to_git() {
        let dir = repo();
        let recorded = head_state(dir.path()).await.unwrap();
        git(dir.path(), &["pack-refs", "--all"]);
        assert!(!loose_head_matches(dir.path(), &recorded).await);
        assert!(head_state_is(dir.path(), &recorded).await.unwrap());
    }

    #[tokio::test]
    async fn a_detached_head_is_left_to_git() {
        let dir = repo();
        git(dir.path(), &["switch", "-q", "--detach"]);
        let recorded = head_state(dir.path()).await.unwrap();
        assert!(!loose_head_matches(dir.path(), &recorded).await);
        assert!(head_state_is(dir.path(), &recorded).await.unwrap());
    }
}
