//! Settings + project lookups used across the worktree provisioning flow.

use sqlx::SqlitePool;

use super::WorktreeMode;
use crate::error::AppError;

/// Look up the project_id for a given feature.
pub async fn get_project_id_for_feature(pool: &SqlitePool, feature_id: i64) -> Result<i64, String> {
    sqlx::query_scalar("SELECT project_id FROM features WHERE id = ?")
        .bind(feature_id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            format!(
                "Failed to look up project for feature {}: {}",
                feature_id, e
            )
        })
}

/// Look up the project directory for a given project_id.
pub async fn get_project_directory(pool: &SqlitePool, project_id: i64) -> Result<String, String> {
    sqlx::query_scalar("SELECT path FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            format!(
                "Failed to look up directory for project {}: {}",
                project_id, e
            )
        })
}

/// Resolve the directory a feature's agent actually runs in: its worktree when
/// one is assigned, otherwise the project directory (features can run "on
/// branch" directly in the project folder). Delegates to the single
/// resolver in [`crate::domain::git::feature_dir`] so checkpoints, rewind/fork,
/// terminals, and Git endpoints all agree.
pub async fn resolve_feature_cwd(pool: &SqlitePool, feature_id: i64) -> Result<String, String> {
    crate::domain::git::feature_dir::resolve_feature_dir(pool, feature_id)
        .await
        .and_then(|dir| dir.map(|dir| dir.cwd().map(str::to_owned)).transpose())
        .map_err(|error| format!("Failed to resolve directory for feature {feature_id}: {error}"))?
        .ok_or_else(|| format!("Failed to look up project for feature {feature_id}: not found"))
}

/// Resolve the recorded worktree only when it still exists and is registered
/// by the owning project repository. Verification and database failures are
/// surfaced rather than silently routing work into a different directory.
/// Provisioning can retry when the recorded checkout is unavailable.
pub async fn resolve_live_worktree(
    pool: &SqlitePool,
    feature_id: i64,
    project_path: &str,
) -> Result<Option<String>, String> {
    async {
        let dir = crate::domain::git::feature_dir::resolve_feature_dir_in_project(
            pool,
            feature_id,
            project_path,
        )
        .await?;
        Ok(dir.live_recorded_cwd().await?.map(str::to_owned))
    }
    .await
    .map_err(|error: AppError| format!("Failed to verify feature worktree: {error}"))
}

/// Read one feature-level setting. A database failure is returned, not read
/// as "unset": callers branch on these values (worktree mode, setup step) and
/// must not take the unset path because a read failed.
pub async fn get_setting(
    pool: &SqlitePool,
    feature_id: i64,
    key: &str,
) -> Result<Option<String>, AppError> {
    crate::domain::git::repository::get_feature_setting(pool, feature_id, key).await
}

pub async fn set_setting(
    pool: &SqlitePool,
    feature_id: i64,
    key: &str,
    value: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT OR REPLACE INTO feature_settings (feature_id, key, value) VALUES (?, ?, ?)",
    )
    .bind(feature_id)
    .bind(key)
    .bind(value)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error setting {key}: {e}"))?;
    Ok(())
}

/// Look up project path + name in one query — both the new and reuse paths
/// need them.
pub(super) async fn lookup_project(
    read_pool: &SqlitePool,
    project_id: i64,
) -> Result<(String, String), String> {
    let project = sqlx::query_as::<_, (String, String)>(
        "SELECT p.path, p.name FROM projects p WHERE p.id = ?",
    )
    .bind(project_id)
    .fetch_optional(read_pool)
    .await
    .map_err(|e| format!("DB error looking up project: {e}"))?
    .ok_or_else(|| format!("Project {project_id} not found"))?;
    crate::shared::git_context::require_git_metadata(std::path::Path::new(&project.0))
        .await
        .map_err(|error| error.to_string())?;
    Ok(project)
}

/// Read the optional `worktree_base_branch` setting. Empty/whitespace values
/// are treated as unset so the caller falls back to project HEAD.
pub(super) async fn read_base_branch(
    read_pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<String>, AppError> {
    Ok(get_setting(read_pool, feature_id, "worktree_base_branch")
        .await?
        .and_then(|v| {
            let trimmed = v.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }))
}

/// Read the user-selected worktree mode from feature settings, falling back
/// to legacy `skip_worktree=true` for older rows.
pub async fn read_worktree_mode(
    read_pool: &SqlitePool,
    feature_id: i64,
) -> Result<WorktreeMode, AppError> {
    if get_setting(read_pool, feature_id, "skip_worktree")
        .await?
        .as_deref()
        == Some("true")
    {
        return Ok(WorktreeMode::Skip);
    }
    let mode = get_setting(read_pool, feature_id, "worktree_mode").await?;
    Ok(match mode.as_deref() {
        Some("skip") => WorktreeMode::Skip,
        Some("reuse") => match get_setting(read_pool, feature_id, "worktree_reuse_branch").await? {
            Some(b) if !b.trim().is_empty() => WorktreeMode::Reuse(b),
            // Misconfigured reuse without a branch — fall back to New so we
            // don't hang the feature on a NotFound. The handler validates
            // this at create time; this is just defense in depth.
            _ => WorktreeMode::New,
        },
        _ => WorktreeMode::New,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn make_pool() -> SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect(":memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT, \
             PRIMARY KEY (feature_id, key))",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    #[tokio::test]
    async fn a_legacy_project_binding_requires_git_for_provisioning_replay() {
        let pool = make_pool().await;
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().to_str().unwrap();
        set_setting(&pool, 1, "worktree_path", project)
            .await
            .unwrap();
        assert_eq!(
            resolve_live_worktree(&pool, 1, project).await.unwrap(),
            None
        );
        std::fs::write(dir.path().join(".git"), "broken metadata").unwrap();
        assert!(resolve_live_worktree(&pool, 1, project).await.is_err());
    }

    #[tokio::test]
    async fn get_setting_reports_a_database_failure_instead_of_unset() {
        let pool = make_pool().await;
        sqlx::query("DROP TABLE feature_settings")
            .execute(&pool)
            .await
            .unwrap();
        assert!(get_setting(&pool, 1, "worktree_mode").await.is_err());
        assert!(read_base_branch(&pool, 1).await.is_err());
    }

    #[tokio::test]
    async fn read_base_branch_returns_none_when_unset() {
        let pool = make_pool().await;
        assert_eq!(read_base_branch(&pool, 1).await.unwrap(), None);
    }

    #[tokio::test]
    async fn read_base_branch_returns_trimmed_value_when_set() {
        let pool = make_pool().await;
        set_setting(&pool, 1, "worktree_base_branch", "  develop  ")
            .await
            .unwrap();
        assert_eq!(
            read_base_branch(&pool, 1).await.unwrap(),
            Some("develop".to_string())
        );
    }

    #[tokio::test]
    async fn read_base_branch_treats_blank_as_unset() {
        let pool = make_pool().await;
        set_setting(&pool, 1, "worktree_base_branch", "   ")
            .await
            .unwrap();
        assert_eq!(read_base_branch(&pool, 1).await.unwrap(), None);
    }

    /// Pool with the tables `resolve_feature_cwd` touches: a feature in a
    /// project whose path is the fallback cwd, plus `feature_settings`.
    async fn make_cwd_pool() -> SqlitePool {
        let pool = make_pool().await;
        sqlx::query("CREATE TABLE projects (id INTEGER PRIMARY KEY, path TEXT NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects (id, path) VALUES (6, '/Users/x/proj')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id) VALUES (1, 6)")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn linked_worktree() -> (tempfile::TempDir, String, String) {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        let worktree = root.path().join("worktree");
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init"][..],
            &["config", "user.email", "test@example.com"],
            &["config", "user.name", "Test"],
            &["config", "commit.gpgsign", "false"],
        ] {
            crate::shared::git_cli::run_git(args, &repo).await.unwrap();
        }
        std::fs::write(repo.join("README.md"), "test").unwrap();
        crate::shared::git_cli::run_git(&["add", "README.md"], &repo)
            .await
            .unwrap();
        crate::shared::git_cli::run_git(&["commit", "-m", "init"], &repo)
            .await
            .unwrap();
        crate::shared::git_cli::run_git(
            &[
                "worktree",
                "add",
                "-b",
                "feature/test",
                worktree.to_str().unwrap(),
            ],
            &repo,
        )
        .await
        .unwrap();
        (
            root,
            repo.to_string_lossy().into_owned(),
            worktree.to_string_lossy().into_owned(),
        )
    }

    #[tokio::test]
    async fn resolve_feature_cwd_prefers_the_worktree_path() {
        let pool = make_cwd_pool().await;
        let (_root, repo, worktree) = linked_worktree().await;
        sqlx::query("UPDATE projects SET path = ? WHERE id = 6")
            .bind(repo)
            .execute(&pool)
            .await
            .unwrap();
        set_setting(&pool, 1, "worktree_path", &worktree)
            .await
            .unwrap();
        assert_eq!(resolve_feature_cwd(&pool, 1).await.unwrap(), worktree);
    }

    #[tokio::test]
    async fn resolve_feature_cwd_falls_back_to_project_dir_without_a_worktree() {
        // The "on branch / no worktree" case — the previous code bailed here,
        // which broke rewind/fork and follow-up checkpoints for the feature.
        let pool = make_cwd_pool().await;
        assert_eq!(
            resolve_feature_cwd(&pool, 1).await.unwrap(),
            "/Users/x/proj"
        );
    }

    #[tokio::test]
    async fn resolve_feature_cwd_treats_blank_worktree_as_no_worktree() {
        let pool = make_cwd_pool().await;
        set_setting(&pool, 1, "worktree_path", "   ").await.unwrap();
        assert_eq!(
            resolve_feature_cwd(&pool, 1).await.unwrap(),
            "/Users/x/proj"
        );
    }

    #[tokio::test]
    async fn resolve_feature_cwd_rejects_a_leftover_non_git_directory() {
        let pool = make_cwd_pool().await;
        let project = tempfile::tempdir().unwrap();
        crate::shared::git_cli::run_git(&["init"], project.path())
            .await
            .unwrap();
        let project_path = project.path().to_string_lossy().into_owned();
        sqlx::query("UPDATE projects SET path = ? WHERE id = 6")
            .bind(&project_path)
            .execute(&pool)
            .await
            .unwrap();
        let leftover = tempfile::tempdir().unwrap();
        set_setting(
            &pool,
            1,
            "worktree_path",
            &leftover.path().to_string_lossy(),
        )
        .await
        .unwrap();
        let error = resolve_feature_cwd(&pool, 1).await.unwrap_err();
        assert!(
            error.contains("The feature's worktree is no longer available"),
            "{error}"
        );
    }
}
