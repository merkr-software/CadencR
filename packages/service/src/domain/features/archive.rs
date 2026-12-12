use sqlx::{QueryBuilder, Sqlite, SqlitePool, Transaction};

use super::models::{ArchivePreview, ArchiveProjectSessionsResponse, ArchiveRequest};
use crate::error::AppError;

mod graph;
use graph::load_graph;

/// A session that is running an agent turn. Mirrors the session-status
/// snapshot predicate
/// (`domain::sessions::repository::queries::get_session_status_snapshot`):
/// `status = 'running'` or a pending question/permission column set. A macro
/// so the queries stay static strings.
macro_rules! busy_session {
    () => {
        "(s.status = 'running' \
         OR s.pending_questions IS NOT NULL \
         OR s.pending_permission IS NOT NULL)"
    };
}

pub async fn preview(pool: &SqlitePool, selected_id: i64) -> Result<ArchivePreview, AppError> {
    let mut connection = pool.acquire().await?;
    Ok(load_graph(&mut connection, selected_id)
        .await?
        .preview(selected_id))
}

/// What an archive changed: the conversations archived and the schedules it
/// paused with them, for the caller to announce once committed.
#[derive(Debug, Default)]
pub struct Archived {
    pub feature_ids: Vec<i64>,
    pub paused_schedule_ids: Vec<i64>,
}

/// Who archives: the user may archive any conversation; an agent
/// (`project_archive_session`) only idle ones, and never its own.
#[derive(Debug, Clone, Copy)]
pub enum Archiver {
    User,
    Agent { caller_id: i64 },
}

/// Archive `selected_id` (with the relatives `request` asks for) inside the
/// caller's transaction, so the cleanup plan commits with it. The schedules
/// aimed at the archived conversations are paused in the same transaction.
///
/// For [`Archiver::Agent`] it is refused when the selection includes the
/// caller, or a conversation whose agent is running or waiting at a gate — it
/// would keep running, hidden. Checked in the archive's own transaction, so
/// nothing starts between check and write.
pub async fn archive_in(
    tx: &mut Transaction<'_, Sqlite>,
    selected_id: i64,
    request: &ArchiveRequest,
    archiver: Archiver,
) -> Result<Archived, AppError> {
    let ids = selection(tx, selected_id, request).await?;
    if let Archiver::Agent { caller_id } = archiver {
        if ids.contains(&caller_id) {
            return Err(AppError::BadRequest(format!(
                "archiving {selected_id} with its parent or descendants would archive \
                 the calling conversation {caller_id}"
            )));
        }
        let busy = busy_ids(tx, &ids).await?;
        if !busy.is_empty() {
            return Err(AppError::Conflict(format!(
                "conversation(s) {busy:?} have a working agent or a pending gate; \
                 archive them once they are idle"
            )));
        }
    }
    let paused_schedule_ids = archive_ids(tx, &ids).await?;
    Ok(Archived {
        feature_ids: ids,
        paused_schedule_ids,
    })
}

#[cfg(test)]
async fn archive(
    pool: &SqlitePool,
    selected_id: i64,
    request: ArchiveRequest,
) -> Result<Vec<i64>, AppError> {
    let mut tx = pool.begin().await?;
    let archived = archive_in(&mut tx, selected_id, &request, Archiver::User).await?;
    tx.commit().await?;
    Ok(archived.feature_ids)
}

async fn selection(
    tx: &mut Transaction<'_, Sqlite>,
    selected_id: i64,
    request: &ArchiveRequest,
) -> Result<Vec<i64>, AppError> {
    let mut ids = vec![selected_id];
    if request.include_parent || request.include_descendants {
        let preview = load_graph(tx, selected_id).await?.preview(selected_id);
        if request.include_parent {
            ids.extend(preview.parent_ids);
        }
        if request.include_descendants {
            ids.extend(preview.descendant_ids);
        }
    }
    ids.sort_unstable();
    ids.dedup();
    Ok(ids)
}

async fn busy_ids(tx: &mut Transaction<'_, Sqlite>, ids: &[i64]) -> Result<Vec<i64>, AppError> {
    let mut query = QueryBuilder::<Sqlite>::new(concat!(
        "SELECT DISTINCT feature_id FROM agent_sessions s WHERE ",
        busy_session!(),
        " AND feature_id IN ("
    ));
    let mut separated = query.separated(", ");
    for id in ids {
        separated.push_bind(id);
    }
    separated.push_unseparated(") ORDER BY feature_id");
    Ok(query.build_query_scalar().fetch_all(&mut **tx).await?)
}

/// Archive every session of a project that is neither pinned nor running an
/// agent turn (`busy_session!`), with the ids of the schedules it paused.
pub async fn archive_project_sessions(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<(ArchiveProjectSessionsResponse, Vec<i64>), AppError> {
    let mut tx = pool.begin().await?;
    crate::domain::projects::service::ensure_project_exists(&mut *tx, project_id).await?;
    let archived_ids: Vec<i64> = sqlx::query_scalar(concat!(
        "SELECT id FROM features \
         WHERE project_id = ? AND status = 'active' AND is_pinned = 0 \
           AND NOT EXISTS ( \
             SELECT 1 FROM agent_sessions s \
             WHERE s.feature_id = features.id AND ",
        busy_session!(),
        ") ORDER BY id"
    ))
    .bind(project_id)
    .fetch_all(&mut *tx)
    .await?;
    let skipped_pinned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM features \
         WHERE project_id = ? AND status = 'active' AND is_pinned = 1",
    )
    .bind(project_id)
    .fetch_one(&mut *tx)
    .await?;
    let skipped_running: i64 = sqlx::query_scalar(concat!(
        "SELECT COUNT(*) FROM features \
         WHERE project_id = ? AND status = 'active' AND is_pinned = 0 \
           AND EXISTS ( \
             SELECT 1 FROM agent_sessions s \
             WHERE s.feature_id = features.id AND ",
        busy_session!(),
        ")"
    ))
    .bind(project_id)
    .fetch_one(&mut *tx)
    .await?;
    let paused_schedule_ids = archive_ids(&mut tx, &archived_ids).await?;
    tx.commit().await?;
    let response = ArchiveProjectSessionsResponse {
        archived_ids,
        skipped_pinned,
        skipped_running,
    };
    Ok((response, paused_schedule_ids))
}

/// Archive `ids` and pause their schedules, returning the schedules paused.
async fn archive_ids(tx: &mut Transaction<'_, Sqlite>, ids: &[i64]) -> Result<Vec<i64>, AppError> {
    // Keep each statement below SQLite's conservative bind-parameter limit.
    for chunk in ids.chunks(500) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "UPDATE features SET status = 'archived', \
             archived_at = COALESCE(archived_at, datetime('now')) WHERE id IN (",
        );
        let mut separated = query.separated(", ");
        for id in chunk {
            separated.push_bind(id);
        }
        separated.push_unseparated(")");
        let result = query.build().execute(&mut **tx).await?;
        if result.rows_affected() != chunk.len() as u64 {
            return Err(AppError::NotFound(
                "An archive target no longer exists".into(),
            ));
        }
    }
    crate::domain::mcp::control::reply_wait::cancel_archived(tx, ids).await?;
    crate::domain::schedules::repository::pause_for_features(tx, ids).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schedules::repository::{
        self as schedules, test_support::once_into_conversation,
    };

    async fn setup() -> (SqlitePool, i64, i64) {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        let first = add_project(&pool, "first").await;
        let second = add_project(&pool, "second").await;
        (pool, first, second)
    }

    async fn add_project(pool: &SqlitePool, name: &str) -> i64 {
        sqlx::query_scalar("INSERT INTO projects (name, path) VALUES (?, ?) RETURNING id")
            .bind(name)
            .bind(format!("/tmp/{name}"))
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn add_feature(pool: &SqlitePool, project: i64, status: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status) VALUES (?, 'f', ?) RETURNING id",
        )
        .bind(project)
        .bind(status)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn link(pool: &SqlitePool, parent: i64, child: i64, kind: &str, created: &str) {
        let source: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status) \
             VALUES (?, 'session', 'paused') RETURNING id",
        )
        .bind(parent)
        .fetch_one(pool)
        .await
        .unwrap();
        let target: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status) \
             VALUES (?, 'session', 'paused') RETURNING id",
        )
        .bind(child)
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_session_links \
             (source_session_id, target_session_id, link_type, created_at) VALUES (?, ?, ?, ?)",
        )
        .bind(source)
        .bind(target)
        .bind(kind)
        .bind(created)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn statuses(pool: &SqlitePool, ids: &[i64]) -> Vec<String> {
        let mut values = Vec::new();
        for id in ids {
            values.push(
                sqlx::query_scalar("SELECT status FROM features WHERE id = ?")
                    .bind(id)
                    .fetch_one(pool)
                    .await
                    .unwrap(),
            );
        }
        values
    }

    #[tokio::test]
    async fn single_archive_does_not_read_the_relationship_graph() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        // Include only archival side effects. Traversing the relationship
        // graph would require agent_session_links, deliberately absent here.
        sqlx::raw_sql(
            "CREATE TABLE features (id INTEGER PRIMARY KEY, status TEXT, archived_at TEXT);
             CREATE TABLE agent_sessions (id INTEGER PRIMARY KEY, feature_id INTEGER);
             CREATE TABLE agent_session_reply_waits (
                 requester_session_id INTEGER, responder_session_id INTEGER,
                 status TEXT, delivery_claim_token TEXT);
             CREATE TABLE schedules (id INTEGER PRIMARY KEY, feature_id INTEGER,
                 enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT);",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO features (id, status) VALUES (1, 'active')")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            archive(&pool, 1, ArchiveRequest::default()).await.unwrap(),
            vec![1]
        );
        assert!(matches!(
            archive(&pool, 2, ArchiveRequest::default()).await,
            Err(AppError::NotFound(_))
        ));
    }

    #[tokio::test]
    async fn archive_batches_large_trees_and_rolls_back_all_chunks_on_failure() {
        let (pool, project, _) = setup().await;
        let root = add_feature(&pool, project, "active").await;
        let children: Vec<i64> = sqlx::query_scalar(
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x < 1001) \
             INSERT INTO features (project_id, title, status) SELECT ?, 'bulk ' || x, 'active' FROM n RETURNING id",
        ).bind(project).fetch_all(&pool).await.unwrap();
        sqlx::query("INSERT INTO agent_sessions (feature_id, agent_type, status) SELECT id, 'session', 'paused' FROM features WHERE project_id = ?")
            .bind(project).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO agent_session_links (source_session_id, target_session_id, link_type) SELECT source.id, target.id, 'spawned' FROM agent_sessions source JOIN agent_sessions target ON target.feature_id != source.feature_id JOIN features f ON f.id = target.feature_id WHERE source.feature_id = ? AND f.project_id = ?")
            .bind(root).bind(project).execute(&pool).await.unwrap();
        let last = children.last().unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "CREATE TRIGGER reject_last BEFORE UPDATE ON features WHEN NEW.id = {last} BEGIN SELECT RAISE(ABORT, 'blocked'); END"
        ))).execute(&pool).await.unwrap();
        let request = || ArchiveRequest {
            include_parent: false,
            include_descendants: true,
            ..Default::default()
        };
        assert!(archive(&pool, root, request()).await.is_err());
        let active: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM features WHERE project_id = ? AND status = 'active'",
        )
        .bind(project)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(active, 1002);
        sqlx::query("DROP TRIGGER reject_last")
            .execute(&pool)
            .await
            .unwrap();
        let response = archive(&pool, root, request()).await.unwrap();
        let mut expected = vec![root];
        expected.extend(children);
        assert_eq!(response, expected);
        let archived: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM features WHERE project_id = ? AND status = 'archived'",
        )
        .bind(project)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(archived, 1002);
    }

    #[tokio::test]
    async fn archive_supports_all_four_selection_combinations() {
        for (include_parent, include_descendants) in
            [(false, false), (true, false), (false, true), (true, true)]
        {
            let (pool, project, _) = setup().await;
            let grandparent = add_feature(&pool, project, "active").await;
            let parent = add_feature(&pool, project, "active").await;
            let selected = add_feature(&pool, project, "active").await;
            let child = add_feature(&pool, project, "active").await;
            let sibling = add_feature(&pool, project, "active").await;
            link(&pool, grandparent, parent, "spawned", "2025-12-31").await;
            link(&pool, parent, selected, "spawned", "2026-01-01").await;
            link(&pool, selected, child, "handoff", "2026-01-02").await;
            link(&pool, parent, sibling, "spawned", "2026-01-03").await;
            let response = archive(
                &pool,
                selected,
                ArchiveRequest {
                    include_parent,
                    include_descendants,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            let mut expected = vec![selected];
            if include_parent {
                expected.push(parent);
            }
            if include_descendants {
                expected.push(child);
            }
            expected.sort_unstable();
            assert_eq!(response, expected);
            let actual = statuses(&pool, &[grandparent, parent, selected, child, sibling]).await;
            assert_eq!(actual[0], "active");
            assert_eq!(
                actual[1],
                if include_parent { "archived" } else { "active" }
            );
            assert_eq!(actual[2], "archived");
            assert_eq!(
                actual[3],
                if include_descendants {
                    "archived"
                } else {
                    "active"
                }
            );
            assert_eq!(actual[4], "active");
        }
    }

    #[tokio::test]
    async fn self_link_is_not_an_eligible_relation() {
        let (pool, project, _) = setup().await;
        let selected = add_feature(&pool, project, "active").await;
        link(&pool, selected, selected, "spawned", "2026-01-01").await;
        let result = preview(&pool, selected).await.unwrap();
        assert_eq!(result.parent_ids, Vec::<i64>::new());
        assert_eq!(result.descendant_ids, Vec::<i64>::new());
        assert!(!result.has_relations);
    }

    #[tokio::test]
    async fn preview_crosses_archived_bridges_and_deep_graphs() {
        let (pool, project, _) = setup().await;
        let root = add_feature(&pool, project, "active").await;
        let bridge = add_feature(&pool, project, "archived").await;
        let leaf = add_feature(&pool, project, "active").await;
        let deep = add_feature(&pool, project, "active").await;
        link(&pool, root, bridge, "spawned", "2026-01-01").await;
        link(&pool, bridge, leaf, "spawned", "2026-01-02").await;
        link(&pool, leaf, deep, "spawned", "2026-01-03").await;
        let result = preview(&pool, root).await.unwrap();
        assert_eq!(result.descendant_ids, vec![leaf, deep]);
        assert!(result.has_relations);
    }

    #[tokio::test]
    async fn canonical_parent_is_earliest_and_graph_is_project_scoped() {
        let (pool, project, other_project) = setup().await;
        let earliest = add_feature(&pool, project, "active").await;
        let later = add_feature(&pool, project, "active").await;
        let selected = add_feature(&pool, project, "active").await;
        let cross = add_feature(&pool, other_project, "active").await;
        link(&pool, later, selected, "spawned", "2026-01-02").await;
        link(&pool, earliest, selected, "handoff", "2026-01-01").await;
        link(&pool, selected, cross, "spawned", "2026-01-03").await;
        let result = preview(&pool, selected).await.unwrap();
        assert_eq!(result.parent_ids, vec![earliest]);
        assert!(!result.descendant_ids.contains(&cross));
    }

    #[tokio::test]
    async fn cyclic_ancestry_detaches_ancestors_and_their_other_children() {
        let (pool, project, _) = setup().await;
        let ancestor = add_feature(&pool, project, "active").await;
        let parent = add_feature(&pool, project, "active").await;
        let selected = add_feature(&pool, project, "active").await;
        let sibling = add_feature(&pool, project, "active").await;
        link(&pool, ancestor, parent, "spawned", "2026-01-01").await;
        link(&pool, parent, selected, "spawned", "2026-01-02").await;
        link(&pool, selected, ancestor, "spawned", "2026-01-03").await;
        link(&pool, parent, sibling, "spawned", "2026-01-04").await;
        let result = preview(&pool, selected).await.unwrap();
        assert!(result.parent_ids.is_empty());
        assert!(result.descendant_ids.is_empty());
        assert!(!result.has_relations);
    }

    #[tokio::test]
    async fn archive_is_atomic_and_preserves_existing_archived_at() {
        let (pool, project, _) = setup().await;
        let selected = add_feature(&pool, project, "active").await;
        let child = add_feature(&pool, project, "active").await;
        link(&pool, selected, child, "spawned", "2026-01-01").await;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "CREATE TRIGGER reject_archive BEFORE UPDATE ON features \
             WHEN NEW.id = {child} AND NEW.status = 'archived' BEGIN SELECT RAISE(ABORT, 'no'); END"
        )))
        .execute(&pool)
        .await
        .unwrap();
        assert!(archive(
            &pool,
            selected,
            ArchiveRequest {
                include_parent: false,
                include_descendants: true,
                ..Default::default()
            },
        )
        .await
        .is_err());
        assert_eq!(
            statuses(&pool, &[selected, child]).await,
            vec!["active", "active"]
        );
        sqlx::query("DROP TRIGGER reject_archive")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE features SET status = 'archived', archived_at = '2020-01-01' WHERE id = ?",
        )
        .bind(child)
        .execute(&pool)
        .await
        .unwrap();
        archive(&pool, child, ArchiveRequest::default())
            .await
            .unwrap();
        let archived_at: String =
            sqlx::query_scalar("SELECT archived_at FROM features WHERE id = ?")
                .bind(child)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(archived_at, "2020-01-01");
    }

    async fn add_pinned_feature(pool: &SqlitePool, project: i64) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status, is_pinned) \
             VALUES (?, 'pinned', 'active', 1) RETURNING id",
        )
        .bind(project)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn add_agent_session(
        pool: &SqlitePool,
        feature: i64,
        status: &str,
        pending_questions: Option<&str>,
    ) {
        sqlx::query(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, pending_questions) \
             VALUES (?, 'session', ?, ?)",
        )
        .bind(feature)
        .bind(status)
        .bind(pending_questions)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn archive_project_sessions_keeps_pinned_and_running_sessions() {
        let (pool, project, other_project) = setup().await;
        let idle = add_feature(&pool, project, "active").await;
        let pinned = add_pinned_feature(&pool, project).await;
        let running = add_feature(&pool, project, "active").await;
        let pending_question = add_feature(&pool, project, "active").await;
        let already_archived = add_feature(&pool, project, "archived").await;
        let other_project_idle = add_feature(&pool, other_project, "active").await;
        add_agent_session(&pool, running, "running", None).await;
        add_agent_session(
            &pool,
            pending_question,
            "paused",
            Some(r#"{"request_id":"r1"}"#),
        )
        .await;

        let (response, _) = archive_project_sessions(&pool, project).await.unwrap();

        assert_eq!(response.archived_ids, vec![idle]);
        assert_eq!(response.skipped_pinned, 1);
        assert_eq!(response.skipped_running, 2);
        assert_eq!(
            statuses(
                &pool,
                &[
                    idle,
                    pinned,
                    running,
                    pending_question,
                    already_archived,
                    other_project_idle
                ]
            )
            .await,
            vec!["archived", "active", "active", "active", "archived", "active"]
        );
    }

    #[tokio::test]
    async fn archive_project_sessions_without_eligible_sessions_archives_nothing() {
        let (pool, project, _) = setup().await;
        add_pinned_feature(&pool, project).await;

        let (response, _) = archive_project_sessions(&pool, project).await.unwrap();

        assert_eq!(response.archived_ids, Vec::<i64>::new());
        assert_eq!(response.skipped_pinned, 1);
        assert_eq!(response.skipped_running, 0);
    }

    #[tokio::test]
    async fn archive_project_sessions_unknown_project_is_not_found() {
        let (pool, _, _) = setup().await;
        assert!(matches!(
            archive_project_sessions(&pool, 999).await,
            Err(AppError::NotFound(_))
        ));
    }

    async fn add_schedule(pool: &SqlitePool, feature: i64) -> i64 {
        let body = once_into_conversation(feature, "2099-01-01T09:00:00Z");
        schedules::insert(pool, body).await.unwrap().id
    }

    async fn armed(pool: &SqlitePool, ids: &[i64]) -> Vec<bool> {
        let mut values = Vec::new();
        for id in ids {
            values.push(schedules::get(pool, *id).await.unwrap().unwrap().enabled);
        }
        values
    }

    #[tokio::test]
    async fn archiving_pauses_the_schedules_of_every_archived_conversation() {
        let (pool, project, _) = setup().await;
        let selected = add_feature(&pool, project, "active").await;
        let child = add_feature(&pool, project, "active").await;
        let unrelated = add_feature(&pool, project, "active").await;
        link(&pool, selected, child, "spawned", "2026-01-01").await;
        let schedules = [
            add_schedule(&pool, selected).await,
            add_schedule(&pool, child).await,
            add_schedule(&pool, unrelated).await,
        ];

        let mut tx = pool.begin().await.unwrap();
        let request = ArchiveRequest {
            include_descendants: true,
            ..Default::default()
        };
        let archived = archive_in(&mut tx, selected, &request, Archiver::User)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        assert_eq!(archived.feature_ids, vec![selected, child]);
        assert_eq!(archived.paused_schedule_ids, schedules[..2].to_vec());
        assert_eq!(armed(&pool, &schedules).await, vec![false, false, true]);
    }

    #[tokio::test]
    async fn a_failed_archive_leaves_its_schedules_armed() {
        let (pool, project, _) = setup().await;
        let selected = add_feature(&pool, project, "active").await;
        let schedule = add_schedule(&pool, selected).await;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "CREATE TRIGGER reject_pause BEFORE UPDATE ON schedules \
             WHEN NEW.id = {schedule} BEGIN SELECT RAISE(ABORT, 'no'); END"
        )))
        .execute(&pool)
        .await
        .unwrap();

        assert!(archive(&pool, selected, ArchiveRequest::default())
            .await
            .is_err());
        assert_eq!(statuses(&pool, &[selected]).await, vec!["active"]);
        assert_eq!(armed(&pool, &[schedule]).await, vec![true]);
    }

    #[tokio::test]
    async fn archiving_project_sessions_pauses_only_the_archived_ones_schedules() {
        let (pool, project, _) = setup().await;
        let idle = add_feature(&pool, project, "active").await;
        let pinned = add_pinned_feature(&pool, project).await;
        let schedules = [
            add_schedule(&pool, idle).await,
            add_schedule(&pool, pinned).await,
        ];

        let (response, paused) = archive_project_sessions(&pool, project).await.unwrap();

        assert_eq!(response.archived_ids, vec![idle]);
        assert_eq!(paused, vec![schedules[0]]);
        assert_eq!(armed(&pool, &schedules).await, vec![false, true]);
    }
}
