//! Who else has a say in removing a conversation's worktree: the user, who
//! made it outside Cadencr, or another conversation that works in it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use sqlx::SqlitePool;

use crate::commands::{canonical_dir, is_managed_worktree};
use crate::error::AppError;
use crate::repository;

/// Whether the user made the worktree: it is outside the folder Cadencr keeps
/// its own in, and the conversation did not ask for a new one (`mode`, its
/// `worktree_mode`), which a changed data folder would leave outside too.
pub fn is_external_worktree(worktree_path: &Path, mode: Option<&str>) -> bool {
    mode != Some("new") && !is_managed_worktree(worktree_path)
}

/// The conversations at work in each worktree, archived ones aside, whatever
/// their project.
pub struct WorktreeUsers {
    by_root: HashMap<PathBuf, Vec<(i64, String)>>,
}

impl WorktreeUsers {
    pub async fn load(pool: &SqlitePool) -> Result<Self, AppError> {
        let users = repository::list_worktree_users(pool).await?;
        let by_root = tokio::task::spawn_blocking(move || {
            let mut by_root: HashMap<PathBuf, Vec<(i64, String)>> = HashMap::new();
            for (feature_id, title, path) in users {
                if let Some(root) = checkout_root(Path::new(&path)) {
                    by_root.entry(root).or_default().push((feature_id, title));
                }
            }
            by_root
        })
        .await
        .map_err(|error| AppError::internal(format!("Failed to compare worktrees: {error}")))?;
        Ok(Self { by_root })
    }

    /// `(id, title)` of the conversations other than `feature_id` that work in
    /// the same worktree. None once it is gone: nothing is left to keep.
    pub fn others(
        &self,
        feature_id: i64,
        worktree_path: &Path,
    ) -> impl Iterator<Item = &(i64, String)> {
        checkout_root(worktree_path)
            .and_then(|root| self.by_root.get(&root))
            .into_iter()
            .flatten()
            .filter(move |(id, _)| *id != feature_id)
    }
}

/// Root of the checkout that holds `path`, which may be a monorepo project's
/// folder within it. A worktree kept inside its own repository has a `.git`
/// of its own, so it is not mistaken for the repository around it.
fn checkout_root(path: &Path) -> Option<PathBuf> {
    if !path.is_dir() {
        return None;
    }
    canonical_dir(path)
        .ancestors()
        .find(|folder| folder.join(".git").exists())
        .map(Path::to_path_buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_worktree_is_external_unless_cadencr_made_it() {
        let elsewhere = Path::new("/somewhere/wt");
        assert!(is_external_worktree(elsewhere, Some("reuse")));
        assert!(is_external_worktree(elsewhere, None));
        assert!(!is_external_worktree(elsewhere, Some("new")));
    }

    #[tokio::test]
    async fn only_a_live_conversation_in_the_same_worktree_uses_it() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        // Claude Code keeps its worktrees inside the repository.
        let worktree = repo.join(".claude/worktrees/one");
        for checkout in [&repo, &worktree, &repo.join(".claude/worktrees/one-more")] {
            std::fs::create_dir_all(checkout.join("app")).unwrap();
            std::fs::write(checkout.join(".git"), "").unwrap();
        }
        let pool = crate::shared::test_db::single_connection_pool().await;
        for sql in [
            "INSERT INTO projects (id, name, path) VALUES (1, 'a', '/a'), (2, 'b', '/a/app')",
            "INSERT INTO features (id, project_id, title, status) VALUES \
             (1, 1, 'self', 'active'), (2, 1, 'archived', 'archived'), (3, 1, 'near', 'active'), \
             (4, 1, 'repository', 'active'), (5, 2, 'subfolder', 'active')",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        let works_in = |feature_id: i64, path: PathBuf| {
            let pool = pool.clone();
            async move {
                sqlx::query("INSERT INTO feature_settings (feature_id, key, value) VALUES (?, 'worktree_path', ?)")
                    .bind(feature_id)
                    .bind(path.to_str().unwrap())
                    .execute(&pool)
                    .await
                    .unwrap();
            }
        };
        works_in(1, worktree.clone()).await;
        works_in(2, worktree.clone()).await;
        works_in(3, repo.join(".claude/worktrees/one-more")).await;
        works_in(4, repo.clone()).await;
        let others = |users: &WorktreeUsers, feature_id: i64, path: &Path| -> Vec<i64> {
            users.others(feature_id, path).map(|(id, _)| *id).collect()
        };
        let users = WorktreeUsers::load(&pool).await.unwrap();
        assert!(others(&users, 1, &worktree).is_empty());

        works_in(5, worktree.join("app")).await;
        let users = WorktreeUsers::load(&pool).await.unwrap();
        assert_eq!(others(&users, 1, &worktree), [5]);
        assert_eq!(others(&users, 5, &worktree.join("app")), [1]);

        std::fs::remove_dir_all(&worktree).unwrap();
        assert!(others(&users, 1, &worktree).is_empty());
    }
}
