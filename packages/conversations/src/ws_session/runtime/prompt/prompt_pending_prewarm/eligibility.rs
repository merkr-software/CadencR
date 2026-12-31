//! Which conversations get a prewarmed runtime: one the user just created,
//! since this service started, still empty, whose first prompt will run in the
//! project folder or in a new worktree forked from the project's current
//! branch.

use std::sync::OnceLock;
use std::time::Instant;

use sqlx::SqlitePool;

use cadencr_projects::workflow::worktree::{self, WorktreeMode};

/// A conversation older than this was not just created, nor its project just
/// changed: it is being reopened (app launch, restored tab, old draft), so it
/// gets no prewarm.
const FRESH_FOR_SECONDS: f64 = 60.0;

static SERVICE_START: OnceLock<Instant> = OnceLock::new();

/// From now on, only conversations created after this call qualify: one made
/// just before a restart is a restored one.
pub fn mark_service_start() {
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

pub struct Prewarm {
    pub placement: Placement,
    pub source: Option<(std::path::PathBuf, String)>,
}

pub async fn prewarm(
    pool: &SqlitePool,
    feature_id: i64,
    db_session_id: i64,
    folder: &std::path::Path,
) -> Result<Option<Prewarm>, String> {
    let Some(placement) = placement(pool, feature_id, db_session_id).await? else {
        return Ok(None);
    };
    let in_git = crate::shared::git_context::has_git_metadata(folder)
        .await
        .map_err(|error| error.to_string())?;
    // A default of "new" is not a request to create a worktree in a plain folder.
    // A new worktree pins its own fork point. A project folder is checked again.
    let source = match (placement, in_git) {
        (Placement::NewWorktree, false) => return Ok(None),
        (Placement::NewWorktree, true) => {
            if !crate::shared::git_cli::head_commit_exists(folder)
                .await
                .map_err(|e| e.to_string())?
            {
                return Ok(None);
            }
            None
        }
        (Placement::ProjectFolder, true) => match worktree::head_state(folder).await {
            Ok(state) => Some((folder.to_owned(), state)),
            Err(error) => {
                if matches!(
                    crate::shared::git_cli::head_is_unborn(folder).await,
                    Ok(true)
                ) {
                    return Ok(None);
                }
                return Err(error);
            }
        },
        (Placement::ProjectFolder, false) => None,
    };
    Ok(Some(Prewarm { placement, source }))
}

/// Which project a conversation is in, and since when if it was changed: what
/// a prewarm is made for.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct Home {
    project_id: i64,
    project_chosen_at: Option<String>,
}

impl Home {
    pub fn was_changed(&self) -> bool {
        self.project_chosen_at.is_some()
    }
}

/// `None` once the conversation is deleted.
pub async fn home(pool: &SqlitePool, feature_id: i64) -> Result<Option<Home>, String> {
    sqlx::query_as("SELECT project_id, project_chosen_at FROM features WHERE id = ?")
        .bind(feature_id)
        .fetch_optional(pool)
        .await
        .map_err(|error| format!("looking the conversation up: {error}"))
}

async fn placement(
    pool: &SqlitePool,
    feature_id: i64,
    db_session_id: i64,
) -> Result<Option<Placement>, String> {
    let uptime = SERVICE_START
        .get()
        .map(|start| start.elapsed().as_secs_f64());
    let fresh_for = uptime.map_or(FRESH_FOR_SECONDS, |uptime| uptime.min(FRESH_FOR_SECONDS));
    let fresh: Option<bool> = sqlx::query_scalar(
        "SELECT (julianday('now') - julianday(COALESCE(project_chosen_at, created_at))) * 86400.0 <= ? \
         FROM features WHERE id = ?",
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
            let default = cadencr_base::settings_store::project_get(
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
    use super::{placement, prewarm, Placement};
    use cadencr_projects::workflow::worktree;

    async fn pool() -> sqlx::SqlitePool {
        let pool = crate::shared::test_db::migrated_pool().await;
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
    async fn plain_folders_can_prewarm_in_place_but_never_in_a_speculative_worktree() {
        let pool = pool().await;
        let folder = tempfile::tempdir().unwrap();
        let now: String = sqlx::query_scalar("SELECT datetime('now')")
            .fetch_one(&pool)
            .await
            .unwrap();
        feature(&pool, 1, &now).await;
        let warm = prewarm(&pool, 1, 100, folder.path())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(warm.placement, Placement::ProjectFolder);
        assert!(warm.source.is_none());

        worktree::set_setting(&pool, 1, "worktree_mode", "new")
            .await
            .unwrap();
        assert!(prewarm(&pool, 1, 100, folder.path())
            .await
            .unwrap()
            .is_none());
        crate::shared::git_cli::run_git(&["init", "-q"], folder.path())
            .await
            .unwrap();
        assert!(prewarm(&pool, 1, 100, folder.path())
            .await
            .unwrap()
            .is_none());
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
