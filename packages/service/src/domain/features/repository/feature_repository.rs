use sqlx::{AssertSqlSafe, SqlitePool};

use super::super::models::{Feature, FeatureStatus};
use super::super::title::{
    GeneratedTitlePolicy, MANUAL_TITLE_REVISION_SETTING_KEY, MANUAL_TITLE_SETTING_KEY,
};
use crate::error::AppError;

const FEATURE_COLUMNS: &str = r#"f.id, f.uuid, f.project_id, f.title, f.status,
           COALESCE(f.type, 'ws-session') as type_, f.label,
           COALESCE(ls.model, f.model_session) AS model_session,
           COALESCE(ls.runtime_provider, f.agent_runtime_session) AS runtime_provider,
           ls.thinking_effort AS thinking_effort,
           ls.permission_mode AS permission_mode,
           ls.codex_permission_mode AS access_mode,
           ls.profile AS profile,
           COALESCE(f.created_at, datetime('now')) as created_at,
           f.is_pinned,
           f.content_compacted_at,
           (SELECT source_session.feature_id FROM agent_session_links link
            JOIN agent_sessions target_session ON target_session.id = link.target_session_id
            JOIN agent_sessions source_session ON source_session.id = link.source_session_id
            WHERE target_session.feature_id = f.id AND link.link_type IN ('spawned', 'handoff')
            ORDER BY link.created_at ASC, link.id ASC LIMIT 1) AS spawned_by_feature_id,
           (SELECT link.link_type FROM agent_session_links link
            JOIN agent_sessions target_session ON target_session.id = link.target_session_id
            WHERE target_session.feature_id = f.id AND link.link_type IN ('spawned', 'handoff')
            ORDER BY link.created_at ASC, link.id ASC LIMIT 1) AS spawn_link_type"#;

/// `activity(feature_id, last_activity_at)` for the features matching `filter`
/// (a `WHERE` body over `features f`): the latest user message in any of their
/// sessions, else the creation time. One correlated lookup per feature through
/// `idx_agent_sessions_feature_id` and `idx_agent_messages_session_role_created`,
/// never a `GROUP BY` over every message.
///
/// `MATERIALIZED` computes it once per feature: as a plain column, the
/// `ORDER BY datetime(last_activity_at)` key would re-run the subquery.
pub(crate) fn last_activity_cte(filter: &str) -> String {
    format!(
        "WITH activity AS MATERIALIZED ( \
           SELECT f.id AS feature_id, COALESCE( \
             (SELECT MAX( \
                (SELECT MAX(m.created_at) \
                 FROM agent_messages m \
                 WHERE m.session_id = s.id AND m.role = 'user')) \
              FROM agent_sessions s \
              WHERE s.feature_id = f.id), \
             f.created_at) AS last_activity_at \
           FROM features f \
           WHERE {filter})"
    )
}

/// Join the latest agent session once so model/provider/thinking come from the same row.
pub(crate) const LATEST_SESSION_JOIN: &str = r#"
LEFT JOIN agent_sessions ls ON ls.id = (
  SELECT id FROM agent_sessions WHERE feature_id = f.id ORDER BY id DESC LIMIT 1
)"#;

/// Conversations matching `filter` (a `WHERE` body), most recently touched
/// first: the latest *user* message in any of their sessions, else the creation
/// time. One ordering for the project lists, Pinned and Recent.
fn by_activity_sql(filter: &str) -> String {
    format!(
        "{} \
         SELECT {FEATURE_COLUMNS}, activity.last_activity_at AS last_activity_at \
         FROM activity \
         JOIN features f ON f.id = activity.feature_id \
         {LATEST_SESSION_JOIN} \
         ORDER BY datetime(activity.last_activity_at) DESC, f.id DESC",
        last_activity_cte(filter)
    )
}

pub async fn list_by_project(
    pool: &SqlitePool,
    project_id: i64,
    include_archived: bool,
) -> Result<Vec<Feature>, AppError> {
    let filter = if include_archived {
        "f.project_id = ?"
    } else {
        "f.project_id = ? AND f.status = 'active'"
    };
    let rows = sqlx::query_as::<_, Feature>(AssertSqlSafe(by_activity_sql(filter)))
        .bind(project_id)
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

/// Only archived conversations of `project_id`, loaded lazily when the
/// sidebar's Archived section opens.
pub async fn list_archived_by_project(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Vec<Feature>, AppError> {
    let rows = sqlx::query_as::<_, Feature>(AssertSqlSafe(by_activity_sql(
        "f.project_id = ? AND f.status = 'archived'",
    )))
    .bind(project_id)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// Count of archived conversations in `project_id`, backed by
/// `idx_features_project_status` so collapsed sidebar sections never fetch
/// hundreds of archived feature rows just to show the counter.
pub async fn count_archived_by_project(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<i64, AppError> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM features WHERE project_id = ? AND status = 'archived'",
    )
    .bind(project_id)
    .fetch_one(pool)
    .await?;
    Ok(count)
}

/// Filter `candidate_ids` down to features belonging to `project_id` (and
/// active-only when `!include_archived`). Used by `GET /api/features/activity`
/// so idle projects with thousands of archived rows never scan or return
/// zero-count entries.
pub async fn filter_ids_by_project(
    pool: &SqlitePool,
    project_id: i64,
    include_archived: bool,
    candidate_ids: &[i64],
) -> Result<Vec<i64>, AppError> {
    if candidate_ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut matched = Vec::new();
    for chunk in candidate_ids.chunks(500) {
        let mut builder =
            sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT id FROM features WHERE project_id = ");
        builder.push_bind(project_id);
        if !include_archived {
            builder.push(" AND status = 'active'");
        }
        builder.push(" AND id IN (");
        let mut separated = builder.separated(", ");
        for id in chunk {
            separated.push_bind(*id);
        }
        separated.push_unseparated(")");
        let rows = builder.build_query_scalar::<i64>().fetch_all(pool).await?;
        matched.extend(rows);
    }
    Ok(matched)
}

/// Every pinned conversation across all projects, for the global sidebar
/// "Pinned" section. Pinning is only offered on active features, but the status
/// filter guards against a stale pin on an archived row.
pub async fn list_pinned(pool: &SqlitePool) -> Result<Vec<Feature>, AppError> {
    let sql = by_activity_sql("f.is_pinned != 0 AND f.status = 'active'");
    let rows = sqlx::query_as::<_, Feature>(AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

/// The `limit` active conversations touched most recently, across all
/// projects, for the sidebar's "Recent" block.
pub async fn list_recent(pool: &SqlitePool, limit: i64) -> Result<Vec<Feature>, AppError> {
    let sql = format!("{} LIMIT ?", by_activity_sql("f.status = 'active'"));
    let rows = sqlx::query_as::<_, Feature>(AssertSqlSafe(sql))
        .bind(limit)
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

/// Every active conversation across all projects, most recently touched
/// first, for the sidebar's cross-project lenses and saved views.
pub async fn list_active(pool: &SqlitePool) -> Result<Vec<Feature>, AppError> {
    let sql = by_activity_sql("f.status = 'active'");
    let rows = sqlx::query_as::<_, Feature>(AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

pub async fn get_by_id(pool: &SqlitePool, id: i64) -> Result<Option<Feature>, AppError> {
    let sql =
        format!("SELECT {FEATURE_COLUMNS} FROM features f {LATEST_SESSION_JOIN} WHERE f.id = ?");
    let row = sqlx::query_as::<_, Feature>(AssertSqlSafe(sql))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    Ok(row)
}

#[allow(dead_code)]
pub async fn create_feature(
    pool: &SqlitePool,
    project_id: i64,
    title: &str,
    type_: &str,
) -> Result<i64, AppError> {
    let result = sqlx::query(
        "INSERT INTO features (project_id, title, status, type, uuid) VALUES (?, ?, 'active', ?, ?)",
    )
    .bind(project_id)
    .bind(title)
    .bind(type_)
    .bind(crate::shared::cross_machine_id::new_uuid())
    .execute(pool)
    .await?;
    Ok(result.last_insert_rowid())
}

pub async fn get_max_session_num(
    conn: &mut sqlx::SqliteConnection,
    project_id: i64,
) -> Result<i64, AppError> {
    let row: Option<(Option<i64>,)> = sqlx::query_as(
        "SELECT MAX(CAST(REPLACE(title, 'Session ', '') AS INTEGER)) FROM features WHERE project_id = ? AND title LIKE 'Session %'",
    )
    .bind(project_id)
    .fetch_optional(conn)
    .await?;
    Ok(row.and_then(|r| r.0).unwrap_or(0))
}

pub async fn update_title_manually(
    pool: &SqlitePool,
    id: i64,
    title: &str,
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE features SET title = ? WHERE id = ?")
        .bind(title)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // Each edit invalidates an in-flight result, even when it restores the
    // same title. Keep the revision, marker and title in one transaction.
    let revision = uuid::Uuid::new_v4().to_string();
    for (key, value) in [
        (MANUAL_TITLE_SETTING_KEY, "true"),
        (MANUAL_TITLE_REVISION_SETTING_KEY, revision.as_str()),
    ] {
        super::settings_repository::upsert_feature_setting(&mut *tx, id, key, value).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn manual_title_revision(
    pool: &SqlitePool,
    id: i64,
) -> Result<Option<String>, AppError> {
    Ok(
        sqlx::query_scalar("SELECT value FROM feature_settings WHERE feature_id = ? AND key = ?")
            .bind(id)
            .bind(MANUAL_TITLE_REVISION_SETTING_KEY)
            .fetch_optional(pool)
            .await?,
    )
}

/// Persist a generated title. Initial automatic naming preserves a manual
/// rename. An explicit request can replace the manual title that existed at
/// admission, as long as another manual edit has not committed since.
pub async fn update_generated_title(
    pool: &SqlitePool,
    id: i64,
    title: &str,
    policy: GeneratedTitlePolicy<'_>,
) -> Result<bool, AppError> {
    let result = match policy {
        GeneratedTitlePolicy::PreserveManualTitle => {
            sqlx::query(
                "UPDATE features SET title = ? WHERE id = ?
                 AND NOT EXISTS(
                     SELECT 1 FROM feature_settings fs
                     WHERE fs.feature_id = features.id AND fs.key = ? AND fs.value = 'true'
                 )",
            )
            .bind(title)
            .bind(id)
            .bind(MANUAL_TITLE_SETTING_KEY)
            .execute(pool)
            .await?
        }
        GeneratedTitlePolicy::ReplaceIfManualTitleUnchanged { revision } => {
            // IS also matches an absent revision on a legacy or untouched row.
            sqlx::query(
                "UPDATE features SET title = ? WHERE id = ?
                 AND (SELECT value FROM feature_settings
                      WHERE feature_id = features.id AND key = ?) IS ?",
            )
            .bind(title)
            .bind(id)
            .bind(MANUAL_TITLE_REVISION_SETTING_KEY)
            .bind(revision)
            .execute(pool)
            .await?
        }
    };
    Ok(result.rows_affected() > 0)
}

/// Stamp `archived_at` on the way into `archived` and clear it on the way out,
/// so un-archiving a feature restarts its retention clock instead of leaving it
/// eligible for compaction the moment it is archived again. `compacted_at` is
/// cleared alongside: a revived feature has no stale sweep record.
/// `content_compacted_at` is kept: content already removed stays removed, and
/// the desktop keeps warning about it.
///
/// Archiving pauses the feature's schedules in the same transaction; their ids
/// are returned for the caller to announce. Unarchiving leaves them paused.
pub async fn update_status(
    pool: &SqlitePool,
    id: i64,
    status: FeatureStatus,
) -> Result<Vec<i64>, AppError> {
    let archive_clause = if status == FeatureStatus::Archived {
        // COALESCE so re-archiving an already-archived feature is idempotent
        // and doesn't silently extend its retention window.
        "archived_at = COALESCE(archived_at, datetime('now'))"
    } else {
        "archived_at = NULL, compacted_at = NULL"
    };
    let mut tx = pool.begin().await?;
    let result = sqlx::query(AssertSqlSafe(format!(
        "UPDATE features SET status = ?, {archive_clause} WHERE id = ?"
    )))
    .bind(status.as_str())
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("feature {id} not found")));
    }
    let paused = if status == FeatureStatus::Archived {
        crate::domain::schedules::repository::pause_for_features(&mut tx, &[id]).await?
    } else {
        Vec::new()
    };
    tx.commit().await?;
    Ok(paused)
}

pub async fn set_pinned(pool: &SqlitePool, id: i64, is_pinned: bool) -> Result<(), AppError> {
    let result = sqlx::query("UPDATE features SET is_pinned = ? WHERE id = ?")
        .bind(if is_pinned { 1 } else { 0 })
        .bind(id)
        .execute(pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("feature {id} not found")));
    }
    Ok(())
}

pub async fn update_label(pool: &SqlitePool, id: i64, label: Option<&str>) -> Result<(), AppError> {
    let result = sqlx::query("UPDATE features SET label = ? WHERE id = ?")
        .bind(label)
        .bind(id)
        .execute(pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("feature {id} not found")));
    }
    Ok(())
}

pub async fn is_empty(pool: &SqlitePool, id: i64) -> Result<bool, AppError> {
    let feature_exists: Option<(i64,)> =
        sqlx::query_as("SELECT 1 FROM features WHERE id = ? LIMIT 1")
            .bind(id)
            .fetch_optional(pool)
            .await?;
    if feature_exists.is_none() {
        return Ok(true);
    }

    let message_exists: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM agent_messages WHERE session_id IN \
         (SELECT id FROM agent_sessions WHERE feature_id = ?) LIMIT 1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    Ok(message_exists.is_none())
}

#[cfg(test)]
mod tests {
    use super::super::super::models::FeatureStatus;
    use super::*;

    async fn setup_pool() -> SqlitePool {
        let pool = SqlitePool::connect(":memory:").await.unwrap();
        sqlx::query(
            r#"CREATE TABLE features (
                id INTEGER PRIMARY KEY, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                project_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                label TEXT,
                type TEXT NOT NULL DEFAULT 'ws-session',
                model_session TEXT,
                agent_runtime_session TEXT,
                created_at TEXT,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                content_compacted_at TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE agent_session_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_session_id INTEGER NOT NULL,
                target_session_id INTEGER NOT NULL,
                link_type TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                note TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE agent_sessions (
                id INTEGER PRIMARY KEY, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                feature_id INTEGER NOT NULL,
                status TEXT NOT NULL,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                runtime_provider TEXT,
                model TEXT,
                thinking_effort TEXT,
                permission_mode TEXT,
                codex_permission_mode TEXT,
                profile TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE agent_messages (
                id INTEGER PRIMARY KEY,
                session_id INTEGER NOT NULL,
                role TEXT,
                created_at TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE feature_settings (
                feature_id INTEGER NOT NULL,
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (feature_id, key)
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    // The `PUT /status` path: archiving pauses the conversation's schedules and
    // reports them; unarchiving leaves them paused for the user to resume.
    #[tokio::test]
    async fn archiving_by_status_pauses_schedules_and_unarchiving_keeps_them_paused() {
        use crate::domain::schedules::repository::test_support::{fixture, once_into_conversation};
        use crate::domain::schedules::repository::{get, insert};
        let (pool, _, feature_id) = fixture().await;
        let body = once_into_conversation(feature_id, "2099-01-01T09:00:00Z");
        let schedule = insert(&pool, body).await.unwrap().id;

        let paused = update_status(&pool, feature_id, FeatureStatus::Archived)
            .await
            .unwrap();
        assert_eq!(paused, vec![schedule]);
        assert!(!get(&pool, schedule).await.unwrap().unwrap().enabled);

        let resumed = update_status(&pool, feature_id, FeatureStatus::Active)
            .await
            .unwrap();
        assert!(resumed.is_empty());
        assert!(!get(&pool, schedule).await.unwrap().unwrap().enabled);
    }

    #[tokio::test]
    async fn update_title_marks_the_title_as_manually_set() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (1, 1, 'Session 1', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();

        update_title_manually(&pool, 1, "Session 42").await.unwrap();

        let row: (String, String) = sqlx::query_as(
            "SELECT f.title, fs.value
             FROM features f
             JOIN feature_settings fs ON fs.feature_id = f.id
             WHERE f.id = 1 AND fs.key = ?",
        )
        .bind(MANUAL_TITLE_SETTING_KEY)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row, ("Session 42".to_string(), "true".to_string()));
    }

    #[tokio::test]
    async fn generated_title_respects_manual_rename_policy() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (1, 1, 'Session 1', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        update_title_manually(&pool, 1, "Manual Name")
            .await
            .unwrap();

        assert!(!update_generated_title(
            &pool,
            1,
            "Implicit Name",
            GeneratedTitlePolicy::PreserveManualTitle,
        )
        .await
        .unwrap());
        let title_after_implicit: (String,) =
            sqlx::query_as("SELECT title FROM features WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(title_after_implicit.0, "Manual Name");
        assert!(update_generated_title(
            &pool,
            1,
            "Requested Name",
            GeneratedTitlePolicy::ReplaceIfManualTitleUnchanged {
                revision: manual_title_revision(&pool, 1).await.unwrap().as_deref(),
            },
        )
        .await
        .unwrap());
        let title: (String,) = sqlx::query_as("SELECT title FROM features WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(title.0, "Requested Name");
    }

    #[tokio::test]
    async fn get_by_id_returns_feature() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES (1, 1, 'f', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let f = get_by_id(&pool, 1).await.unwrap().unwrap();
        assert_eq!(f.title, "f");
        assert_eq!(f.type_, "ws-session");
    }

    #[tokio::test]
    async fn list_by_project_hides_archived_features() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES \
             (1, 1, 'active', 'active', 'ws-session'), \
             (2, 1, 'hidden', 'archived', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let features = list_by_project(&pool, 1, false).await.unwrap();
        assert_eq!(features.len(), 1);
        assert_eq!(features[0].id, 1);
        assert_eq!(features[0].status, FeatureStatus::Active);
    }

    #[tokio::test]
    async fn list_by_project_derives_spawn_parent_feature() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status) VALUES
             (1, 1, 'parent', 'active'), (2, 1, 'spawned child', 'active'),
             (3, 1, 'handoff child', 'active')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, status) VALUES
             (10, 1, 'paused'), (20, 2, 'paused'), (30, 3, 'paused')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_session_links (source_session_id, target_session_id, link_type)
             VALUES (10, 20, 'spawned'), (10, 30, 'handoff')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let features = list_by_project(&pool, 1, false).await.unwrap();
        let child = features.iter().find(|feature| feature.id == 2).unwrap();
        assert_eq!(child.spawned_by_feature_id, Some(1));
        assert_eq!(child.spawn_link_type.as_deref(), Some("spawned"));
        let handoff = features.iter().find(|feature| feature.id == 3).unwrap();
        assert_eq!(handoff.spawned_by_feature_id, Some(1));
        assert_eq!(handoff.spawn_link_type.as_deref(), Some("handoff"));
    }

    #[tokio::test]
    async fn list_by_project_can_include_archived_features() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, created_at) VALUES \
             (1, 1, 'active', 'active', 'ws-session', '2026-01-01T00:00:00Z'), \
             (2, 1, 'archived', 'archived', 'ws-session', '2026-01-02T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let features = list_by_project(&pool, 1, true).await.unwrap();
        let statuses: Vec<FeatureStatus> = features.iter().map(|feature| feature.status).collect();
        assert_eq!(features.len(), 2);
        assert_eq!(
            statuses,
            vec![FeatureStatus::Archived, FeatureStatus::Active]
        );
    }

    #[tokio::test]
    async fn list_by_project_orders_by_latest_user_message() {
        let pool = setup_pool().await;
        // Feature 1 is created first but its only user message is older.
        // Feature 2 is created later and has the newest user message, so it
        // must sort first. An assistant message on feature 1 is newer than
        // everything but must be ignored.
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, created_at) VALUES \
             (1, 1, 'older', 'active', 'ws-session', '2026-01-01T00:00:00Z'), \
             (2, 1, 'newer', 'active', 'ws-session', '2026-01-02T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, status) VALUES (10, 1, 'paused'), (20, 2, 'paused')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, created_at) VALUES \
             (10, 'user', '2026-02-01T00:00:00Z'), \
             (20, 'user', '2026-03-01T00:00:00Z'), \
             (10, 'assistant', '2026-04-01T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let features = list_by_project(&pool, 1, false).await.unwrap();
        let ids: Vec<i64> = features.iter().map(|f| f.id).collect();
        assert_eq!(ids, vec![2, 1]);
    }

    #[tokio::test]
    async fn list_by_project_exposes_last_activity_at() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, created_at) VALUES \
             (1, 1, 'talked', 'active', 'ws-session', '2026-01-01T00:00:00Z'), \
             (2, 1, 'silent', 'active', 'ws-session', '2026-01-02T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (10, 1, 'paused')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, created_at) VALUES \
             (10, 'user', '2026-02-01T00:00:00Z'), \
             (10, 'assistant', '2026-04-01T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let features = list_by_project(&pool, 1, false).await.unwrap();
        let activity: Vec<(i64, Option<&str>)> = features
            .iter()
            .map(|f| (f.id, f.last_activity_at.as_deref()))
            .collect();
        // Latest user message, else creation time; assistant messages don't count.
        assert_eq!(
            activity,
            vec![
                (1, Some("2026-02-01T00:00:00Z")),
                (2, Some("2026-01-02T00:00:00Z")),
            ]
        );
    }

    #[tokio::test]
    async fn list_pinned_returns_only_active_pinned_across_projects() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, is_pinned, created_at) VALUES \
             (1, 1, 'pinned-a', 'active', 'ws-session', 1, '2026-01-01T00:00:00Z'), \
             (2, 2, 'pinned-b', 'active', 'ws-session', 1, '2026-01-03T00:00:00Z'), \
             (3, 1, 'unpinned', 'active', 'ws-session', 0, '2026-01-02T00:00:00Z'), \
             (4, 2, 'pinned-archived', 'archived', 'ws-session', 1, '2026-01-04T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let pinned = list_pinned(&pool).await.unwrap();
        let ids: Vec<i64> = pinned.iter().map(|f| f.id).collect();
        // Pinned active features from both projects, newest creation first; the
        // unpinned and the archived-but-pinned rows are excluded.
        assert_eq!(ids, vec![2, 1]);
    }

    #[tokio::test]
    async fn list_recent_returns_latest_active_across_projects() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, created_at) VALUES \
             (1, 1, 'old', 'active', 'ws-session', '2026-01-01T00:00:00Z'), \
             (2, 2, 'newest', 'active', 'ws-session', '2026-01-04T00:00:00Z'), \
             (3, 1, 'middle', 'active', 'ws-session', '2026-01-02T00:00:00Z'), \
             (4, 2, 'archived', 'archived', 'ws-session', '2026-01-05T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let recent = list_recent(&pool, 2).await.unwrap();
        let ids: Vec<i64> = recent.iter().map(|f| f.id).collect();
        // Newest first across both projects, capped at the limit; the archived
        // row never shows even though it is the newest.
        assert_eq!(ids, vec![2, 3]);
        assert!(recent.iter().all(|f| f.last_activity_at.is_some()));
    }

    #[tokio::test]
    async fn list_active_returns_every_active_across_projects() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, is_pinned, created_at) VALUES \
             (1, 1, 'old', 'active', 'ws-session', 0, '2026-01-01T00:00:00Z'), \
             (2, 2, 'newest', 'active', 'ws-session', 1, '2026-01-04T00:00:00Z'), \
             (3, 1, 'middle', 'active', 'ws-session', 0, '2026-01-02T00:00:00Z'), \
             (4, 2, 'archived', 'archived', 'ws-session', 0, '2026-01-05T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let ids: Vec<i64> = list_active(&pool)
            .await
            .unwrap()
            .iter()
            .map(|f| f.id)
            .collect();
        // Pinned ones included, archived ones left out, newest first.
        assert_eq!(ids, vec![2, 3, 1]);
    }

    #[tokio::test]
    async fn set_pinned_persists_and_surfaces_in_get_by_id() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES (1, 1, 'f', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(!get_by_id(&pool, 1).await.unwrap().unwrap().is_pinned);

        set_pinned(&pool, 1, true).await.unwrap();
        assert!(get_by_id(&pool, 1).await.unwrap().unwrap().is_pinned);

        set_pinned(&pool, 1, false).await.unwrap();
        assert!(!get_by_id(&pool, 1).await.unwrap().unwrap().is_pinned);
    }

    #[tokio::test]
    async fn set_pinned_missing_feature_errors() {
        let pool = setup_pool().await;
        assert!(set_pinned(&pool, 99, true).await.is_err());
    }

    #[tokio::test]
    async fn get_by_id_missing_returns_none() {
        let pool = setup_pool().await;
        assert!(get_by_id(&pool, 99).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn is_empty_returns_true_when_ws_session_has_no_messages() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES \
             (1, 1, 'empty', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (10, 1, 'paused')")
            .execute(&pool)
            .await
            .unwrap();

        assert!(is_empty(&pool, 1).await.unwrap());
    }

    #[tokio::test]
    async fn is_empty_returns_false_when_ws_session_has_messages() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES \
             (1, 1, 'non-empty', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO agent_sessions (id, feature_id, status) VALUES (10, 1, 'paused')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO agent_messages (session_id) VALUES (10)")
            .execute(&pool)
            .await
            .unwrap();

        assert!(!is_empty(&pool, 1).await.unwrap());
    }

    #[tokio::test]
    async fn filter_ids_by_project_filters_project_and_archive_status() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES \
             (1, 1, 'p1-active', 'active', 'ws-session'), \
             (2, 1, 'p1-archived', 'archived', 'ws-session'), \
             (3, 2, 'p2-active', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(filter_ids_by_project(&pool, 1, true, &[])
            .await
            .unwrap()
            .is_empty());

        let active_ids = filter_ids_by_project(&pool, 1, false, &[1, 2, 3])
            .await
            .unwrap();
        assert_eq!(active_ids, vec![1]);

        let mut all_p1_ids = filter_ids_by_project(&pool, 1, true, &[1, 2, 3])
            .await
            .unwrap();
        all_p1_ids.sort_unstable();
        assert_eq!(all_p1_ids, vec![1, 2]);
    }

    #[tokio::test]
    async fn archived_list_and_count_return_only_project_archived_rows() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type) VALUES \
             (1, 1, 'p1-active', 'active', 'ws-session'), \
             (2, 1, 'p1-archived-a', 'archived', 'ws-session'), \
             (3, 1, 'p1-archived-b', 'archived', 'ws-session'), \
             (4, 2, 'p2-archived', 'archived', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(count_archived_by_project(&pool, 1).await.unwrap(), 2);
        assert_eq!(count_archived_by_project(&pool, 2).await.unwrap(), 1);
        let archived = list_archived_by_project(&pool, 1).await.unwrap();
        let mut ids: Vec<i64> = archived.into_iter().map(|f| f.id).collect();
        ids.sort_unstable();
        assert_eq!(ids, vec![2, 3]);
    }

    #[tokio::test]
    async fn by_activity_uses_covering_indexes_without_full_message_scan() {
        use crate::shared::test_query_plan::{assert_no_full_scan, migrated_pool, plan_details};
        let pool = migrated_pool().await;

        for (filter, bind_project) in [
            ("f.project_id = ? AND f.status = 'active'", true),
            ("f.project_id = ? AND f.status = 'archived'", true),
            ("f.project_id = ?", true),
            ("f.is_pinned != 0 AND f.status = 'active'", false),
            ("f.status = 'active'", false),
        ] {
            let sql = format!("EXPLAIN QUERY PLAN {}", by_activity_sql(filter));
            let mut query = sqlx::query_as::<_, (i64, i64, i64, String)>(AssertSqlSafe(sql));
            if bind_project {
                query = query.bind(1_i64);
            }
            let joined = plan_details(&query.fetch_all(&pool).await.unwrap());

            assert!(
                joined.contains("idx_agent_sessions_feature_id"),
                "expected per-feature session lookups to use idx_agent_sessions_feature_id:\n{joined}"
            );
            assert!(
                joined.contains("idx_agent_messages_session_role_created"),
                "expected user message lookup to use idx_agent_messages_session_role_created:\n{joined}"
            );
            assert!(
                !joined.contains("USE TEMP B-TREE FOR GROUP BY"),
                "must not build a global GROUP BY:\n{joined}"
            );
            assert_eq!(
                joined.matches("idx_agent_messages_session_role_created").count(),
                1,
                "the activity subquery must run once per feature, not again for ORDER BY:\n{joined}"
            );
            assert_no_full_scan(&joined, &["activity"]);
        }
        let plan = sqlx::query_as::<_, (i64, i64, i64, String)>(AssertSqlSafe(format!(
            "EXPLAIN QUERY PLAN {}",
            by_activity_sql("f.project_id = ? AND f.status = 'active'")
        )))
        .bind(1_i64)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(
            plan_details(&plan).contains("idx_features_project_status"),
            "expected features lookup to use idx_features_project_status"
        );

        // Functional ordering check across multiple projects, multiple sessions, and archived rows.
        sqlx::query(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p1', '/tmp/p1'), (2, 'p2', '/tmp/p2')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type, created_at) VALUES \
             (1, 1, 'f1', 'active', 'ws-session', '2026-01-01T00:00:00Z'), \
             (2, 1, 'f2', 'active', 'ws-session', '2026-01-05T00:00:00Z'), \
             (3, 1, 'f3-archived', 'archived', 'ws-session', '2026-01-06T00:00:00Z'), \
             (4, 2, 'f4-other-project', 'active', 'ws-session', '2026-01-07T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES \
             (10, 1, 'session', 'paused'), \
             (11, 1, 'session', 'paused'), \
             (20, 2, 'session', 'paused'), \
             (30, 3, 'session', 'paused')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content, message_type, created_at) VALUES \
             (10, 'user', 'early', 'user_message', '2026-02-01T00:00:00Z'), \
             (11, 'user', 'latest on f1 second session', 'user_message', '2026-04-01T00:00:00Z'), \
             (20, 'user', 'mid on f2', 'user_message', '2026-03-01T00:00:00Z'), \
             (20, 'assistant', 'ignored assistant', 'text', '2026-05-01T00:00:00Z'), \
             (30, 'user', 'archived newest', 'user_message', '2026-06-01T00:00:00Z')",
        )
        .execute(&pool)
        .await
        .unwrap();

        let active = list_by_project(&pool, 1, false).await.unwrap();
        let active_ids: Vec<i64> = active.iter().map(|f| f.id).collect();
        assert_eq!(active_ids, vec![1, 2]);
        assert_eq!(
            active[0].last_activity_at.as_deref(),
            Some("2026-04-01T00:00:00Z")
        );

        let with_archived = list_by_project(&pool, 1, true).await.unwrap();
        let with_archived_ids: Vec<i64> = with_archived.iter().map(|f| f.id).collect();
        assert_eq!(with_archived_ids, vec![3, 1, 2]);
    }
}
