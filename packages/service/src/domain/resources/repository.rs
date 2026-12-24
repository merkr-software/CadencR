use std::collections::{HashMap, HashSet};
use std::path::Path;

use sqlx::{AssertSqlSafe, SqlitePool};

use crate::domain::features::repository::LATEST_SESSION_JOIN;
use crate::domain::ports::attribution::FeatureDir;
use crate::domain::ports::repository::unambiguous_dirs;
use crate::error::AppError;

/// What a conversation is called and which agent it runs, for clients that do
/// not hold it.
#[derive(Debug, PartialEq, Eq, sqlx::FromRow)]
pub(super) struct Conversation {
    pub title: String,
    pub project_id: i64,
    pub project_name: String,
    pub runtime_provider: Option<String>,
}

/// The conversations with these ids, archived ones included.
pub(super) async fn conversations(
    pool: &SqlitePool,
    ids: &[i64],
) -> Result<HashMap<i64, Conversation>, AppError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    #[derive(sqlx::FromRow)]
    struct Row {
        id: i64,
        #[sqlx(flatten)]
        conversation: Conversation,
    }
    let sql = format!(
        "SELECT f.id, f.title, f.project_id, p.name AS project_name,
                COALESCE(ls.runtime_provider, f.agent_runtime_session) AS runtime_provider
         FROM features f
         JOIN projects p ON p.id = f.project_id
         {LATEST_SESSION_JOIN}
         WHERE f.id IN (SELECT value FROM json_each(?))"
    );
    let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(sql))
        .bind(serde_json::json!(ids).to_string())
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| (row.id, row.conversation))
        .collect())
}

/// Worktrees of archived conversations that one of `cwds` lies in: a server can
/// outlive the archiving. A path an active conversation uses is that one's.
///
/// Looked up from the directories in use, not listed: archived conversations
/// pile up by the thousand.
pub(super) async fn archived_worktree_dirs(
    pool: &SqlitePool,
    cwds: impl Iterator<Item = &str>,
) -> Result<Vec<FeatureDir>, AppError> {
    let used: HashSet<&str> = cwds
        .flat_map(|cwd| Path::new(cwd).ancestors())
        .filter_map(Path::to_str)
        .collect();
    let rows = sqlx::query_as::<_, (i64, String, String)>(
        "WITH worktrees AS (
           SELECT f.id, f.status, f.project_id, RTRIM(TRIM(fs.value), '/') AS path
           FROM feature_settings fs
           JOIN features f ON f.id = fs.feature_id
           WHERE fs.key = 'worktree_path'
             AND RTRIM(TRIM(fs.value), '/') IN (SELECT value FROM json_each(?))
         )
         SELECT w.id, w.path, p.path
         FROM worktrees w
         JOIN projects p ON p.id = w.project_id
         WHERE w.status <> 'active' AND w.path <> ''
           AND NOT EXISTS (
             SELECT 1 FROM worktrees a WHERE a.path = w.path AND a.status = 'active'
           )",
    )
    .bind(serde_json::json!(used).to_string())
    .fetch_all(pool)
    .await?;
    unambiguous_dirs(rows).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_db::migrated_pool;

    async fn execute(pool: &SqlitePool, statements: &[&'static str]) {
        for statement in statements {
            sqlx::query(*statement).execute(pool).await.unwrap();
        }
    }

    #[tokio::test]
    async fn describes_archived_conversations_and_skips_deleted_ones() {
        let pool = migrated_pool().await;
        execute(
            &pool,
            &[
                "INSERT INTO projects (id, name, path) VALUES (1, 'web', '/repo')",
                "INSERT INTO features (id, project_id, title, status, agent_runtime_session) VALUES
                    (5, 1, 'Login', 'active', 'claude_code'),
                    (6, 1, 'Old build', 'archived', 'claude_code'),
                    (7, 1, 'Idle', 'active', NULL),
                    (8, 1, 'Terminal only', 'active', NULL)",
                "INSERT INTO agent_sessions (id, feature_id, agent_type, runtime_provider) VALUES
                    (1, 5, 'ws-session', 'claude_code'),
                    (2, 5, 'ws-session', 'codex_app_server')",
            ],
        )
        .await;

        let named = conversations(&pool, &[5, 6, 8, 99]).await.unwrap();

        let conversation = |title: &str, provider: Option<&str>| Conversation {
            title: title.to_string(),
            project_id: 1,
            project_name: "web".to_string(),
            runtime_provider: provider.map(ToString::to_string),
        };
        assert_eq!(
            named,
            HashMap::from([
                (5, conversation("Login", Some("codex_app_server"))),
                (6, conversation("Old build", Some("claude_code"))),
                (8, conversation("Terminal only", None)),
            ])
        );
    }

    #[tokio::test]
    async fn finds_the_archived_worktree_a_process_still_runs_in() {
        let pool = migrated_pool().await;
        execute(
            &pool,
            &[
                "INSERT INTO projects (id, name, path) VALUES (1, 'web', '/repo')",
                "INSERT INTO features (id, project_id, title, status) VALUES
                    (1, 1, 'Archived', 'archived'),
                    (2, 1, 'Reused', 'archived'),
                    (3, 1, 'Reuses it', 'active'),
                    (4, 1, 'No worktree', 'archived'),
                    (5, 1, 'Nothing runs', 'archived')",
                "INSERT INTO feature_settings (feature_id, key, value) VALUES
                    (1, 'worktree_path', '/w/archived/'),
                    (2, 'worktree_path', '/w/reused'),
                    (3, 'worktree_path', '/w/reused'),
                    (4, 'worktree_path', '/repo'),
                    (5, 'worktree_path', '/w/quiet')",
            ],
        )
        .await;

        let cwds = ["/w/archived/packages/web", "/w/reused", "/repo", "/"];
        let dirs = archived_worktree_dirs(&pool, cwds.into_iter())
            .await
            .unwrap();

        let found: Vec<_> = dirs
            .iter()
            .map(|dir| (dir.feature_id, dir.path.as_str()))
            .collect();
        assert_eq!(found, [(1, "/w/archived")]);
    }
}
