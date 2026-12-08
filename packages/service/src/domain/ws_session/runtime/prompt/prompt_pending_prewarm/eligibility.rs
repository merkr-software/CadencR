//! Which conversations get a prewarmed runtime: one the user just created,
//! since this service started, still empty, whose first prompt will run in the
//! project folder or in a new worktree forked from the project's current
//! branch.

use std::sync::OnceLock;
use std::time::Instant;

use sqlx::SqlitePool;

use crate::domain::workflow::worktree::{self, WorktreeMode};

/// A conversation older than this was not just created: it is being reopened
/// (app launch, restored tab), so it gets no prewarm.
const FRESH_FOR_SECONDS: f64 = 60.0;

static SERVICE_START: OnceLock<Instant> = OnceLock::new();

/// From now on, only conversations created after this call qualify: one made
/// just before a restart is a restored one.
pub(super) fn mark_service_start() {
    use crate::shared::discard::KeepFirst;
    SERVICE_START.keep_first(Instant::now());
}

/// Where a qualifying conversation's first prompt runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Placement {
    ProjectFolder,
    /// A new worktree on a new branch from the project's current branch.
    NewWorktree,
}

pub(super) async fn placement(
    pool: &SqlitePool,
    feature_id: i64,
    db_session_id: i64,
) -> Result<Option<Placement>, String> {
    let uptime = SERVICE_START
        .get()
        .map(|start| start.elapsed().as_secs_f64());
    let fresh_for = uptime.map_or(FRESH_FOR_SECONDS, |uptime| uptime.min(FRESH_FOR_SECONDS));
    let fresh: Option<bool> = sqlx::query_scalar(
        "SELECT (julianday('now') - julianday(created_at)) * 86400.0 <= ? FROM features WHERE id = ?",
    )
    .bind(fresh_for)
    .bind(feature_id)
    .fetch_optional(pool)
    .await
    .map_err(|error| format!("reading the conversation's age: {error}"))?;
    if fresh != Some(true) {
        return Ok(None);
    }
    let has_messages: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM agent_messages WHERE session_id = ?)")
            .bind(db_session_id)
            .fetch_one(pool)
            .await
            .map_err(|error| format!("reading the conversation's messages: {error}"))?;
    if has_messages {
        return Ok(None);
    }
    first_prompt_placement(pool, feature_id).await
}

/// No worktree (nor its branch, nor a base branch) chosen yet, and the
/// conversation's mode, else the project's default, skips one or makes one.
pub(super) async fn first_prompt_placement(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<Placement>, String> {
    for key in ["worktree_path", "worktree_branch", "worktree_base_branch"] {
        let value = worktree::get_setting(pool, feature_id, key)
            .await
            .map_err(|error| error.to_string())?;
        if value.is_some_and(|value| !value.trim().is_empty()) {
            return Ok(None);
        }
    }
    let mut chosen = false;
    for key in ["worktree_mode", "skip_worktree"] {
        chosen |= worktree::get_setting(pool, feature_id, key)
            .await
            .map_err(|error| error.to_string())?
            .is_some();
    }
    let mode = match chosen {
        true => worktree::read_worktree_mode(pool, feature_id)
            .await
            .map_err(|error| error.to_string())?,
        false => {
            let project_id = worktree::get_project_id_for_feature(pool, feature_id).await?;
            let default = crate::domain::settings_store::project_get(
                pool,
                project_id,
                "default_worktree_mode",
            )
            .await
            .map_err(|error| error.to_string())?;
            // Read as the composer's `parseDefaultWorktreeMode` reads it.
            match default.as_deref() {
                Some("skip") => WorktreeMode::Skip,
                _ => WorktreeMode::New,
            }
        }
    };
    Ok(match mode {
        WorktreeMode::Skip => Some(Placement::ProjectFolder),
        WorktreeMode::New => Some(Placement::NewWorktree),
        WorktreeMode::Reuse(_) => None,
    })
}

#[cfg(test)]
mod tests {
    use super::{placement, Placement};
    use crate::domain::workflow::worktree;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    async fn pool() -> sqlx::SqlitePool {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn feature(pool: &sqlx::SqlitePool, id: i64, created_at: &str) {
        sqlx::query(
            "INSERT INTO features (id, project_id, title, created_at) VALUES (?, 1, 'F', ?)",
        )
        .bind(id)
        .bind(created_at)
        .execute(pool)
        .await
        .unwrap();
        worktree::set_setting(pool, id, "worktree_mode", "skip")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn only_a_just_created_conversation_qualifies() {
        let pool = pool().await;
        let now: String = sqlx::query_scalar("SELECT datetime('now')")
            .fetch_one(&pool)
            .await
            .unwrap();
        feature(&pool, 1, &now).await;
        let placed = placement(&pool, 1, 100).await.unwrap();
        assert_eq!(placed, Some(Placement::ProjectFolder));

        // Reopened later (app launch, restored tab).
        feature(&pool, 2, "2026-01-01 10:00:00").await;
        assert_eq!(placement(&pool, 2, 101).await.unwrap(), None);

        feature(&pool, 3, &now).await;
        worktree::set_setting(&pool, 3, "worktree_mode", "new")
            .await
            .unwrap();
        let placed = placement(&pool, 3, 102).await.unwrap();
        assert_eq!(placed, Some(Placement::NewWorktree));

        // A new worktree from a chosen base branch is made by the prompt.
        worktree::set_setting(&pool, 3, "worktree_base_branch", "develop")
            .await
            .unwrap();
        assert_eq!(placement(&pool, 3, 102).await.unwrap(), None);
    }

    #[tokio::test]
    async fn the_project_default_places_a_conversation_without_its_own_mode() {
        let pool = pool().await;
        let now: String = sqlx::query_scalar("SELECT datetime('now')")
            .fetch_one(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title, created_at) VALUES (4, 1, 'F', ?)",
        )
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();
        let placed = placement(&pool, 4, 103).await.unwrap();
        assert_eq!(placed, Some(Placement::NewWorktree));
    }
}
