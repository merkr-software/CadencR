//! `workspace_list_conversations`: a project's conversations as its sidebar
//! shows them, one row each, whatever number of agent sessions they hold.

use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use serde_json::{json, Value};
use sqlx::{FromRow, QueryBuilder, Sqlite};

use super::helpers::turn_state;
use super::project_list::{current_project, ProjectSummary};
use super::workspace_args::limit_from_args;
use crate::context::McpContext;
use cadencr_conversations::session_status::{derive_status_from_db, DbStatusInputs};
use cadencr_projects::features::service::list_labels_by_project;

/// SQLite spelling of the timestamps returned, compared and paged on. Rows
/// store them with a space or with `T…Z`, so none is compared as stored.
const ISO: &str = "'%Y-%m-%dT%H:%M:%SZ'";
const ISO_CHRONO: &str = "%Y-%m-%dT%H:%M:%SZ";

#[derive(FromRow)]
struct ConversationRow {
    id: i64,
    title: String,
    label: Option<String>,
    archived: bool,
    last_activity_at: String,
    worktree_path: Option<String>,
    branch: Option<String>,
    session_id: Option<i64>,
    session_status: Option<String>,
    pending_permission: bool,
    pending_question: bool,
    runtime_provider: Option<String>,
    model: Option<String>,
}

struct Filters {
    project_id: i64,
    include_archived: bool,
    active_since: Option<String>,
    before: Option<(String, i64)>,
    limit: i64,
}

pub async fn list_conversations(ctx: &McpContext, args: &Value) -> Result<Value, String> {
    let project = project(ctx, optional(args, "project_id", Value::as_i64)?).await?;
    let filters = Filters {
        project_id: project.id,
        include_archived: optional(args, "include_archived", Value::as_bool)?.unwrap_or(false),
        active_since: optional(args, "active_since", Value::as_str)?
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(utc_timestamp)
            .transpose()?,
        before: cursor(args)?,
        limit: limit_from_args(args),
    };
    let mut rows: Vec<ConversationRow> = select(&filters)
        .build_query_as()
        .fetch_all(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to list conversations: {e}"))?;
    let has_more = rows.len() as i64 > filters.limit;
    rows.truncate(filters.limit as usize);
    let next_cursor = rows.last().filter(|_| has_more).map(|row| {
        json!({ "before_activity_at": row.last_activity_at, "before_conversation_id": row.id })
    });
    let labels = list_labels_by_project(&ctx.read_pool, project.id)
        .await
        .map_err(|e| format!("Failed to list the project's labels: {e}"))?;
    Ok(json!({
        "project": project,
        "source_session_id": ctx.source_session_id,
        "labels": labels,
        "conversations": rows.into_iter().map(conversation_json).collect::<Vec<_>>(),
        "next_cursor": next_cursor,
    }))
}

async fn project(ctx: &McpContext, project_id: Option<i64>) -> Result<ProjectSummary, String> {
    let Some(id) = project_id else {
        return current_project(ctx).await;
    };
    sqlx::query_as("SELECT id, name, path FROM projects WHERE id = ?")
        .bind(id)
        .fetch_optional(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read the project: {e}"))?
        .ok_or_else(|| format!("Project {id} was not found (see workspace_list_projects)"))
}

/// The last activity is the latest message of any role, read through
/// `(session_id, id DESC)`: one seek per session, never a scan of the messages.
/// The session shown is the one to act on: waiting on a gate, else working,
/// else the latest, which is how archiving decides a conversation is busy.
fn select(filters: &Filters) -> QueryBuilder<Sqlite> {
    let mut query = QueryBuilder::new(format!(
        "WITH activity AS MATERIALIZED ( \
           SELECT f.id AS feature_id, COALESCE( \
             (SELECT MAX(strftime({ISO}, \
                (SELECT m.created_at FROM agent_messages m \
                 WHERE m.session_id = s.id ORDER BY m.id DESC LIMIT 1))) \
              FROM agent_sessions s WHERE s.feature_id = f.id), \
             strftime({ISO}, f.created_at), '') AS last_activity_at \
           FROM features f WHERE f.project_id = "
    ));
    query.push_bind(filters.project_id);
    query.push(if filters.include_archived {
        " AND f.status <> 'provisional'"
    } else {
        " AND f.status = 'active'"
    });
    query.push(
        ") SELECT f.id, f.title, f.label, f.status = 'archived' AS archived, \
           a.last_activity_at, wt.value AS worktree_path, \
           COALESCE(wb.value, fb.value, rb.value) AS branch, \
           s.id AS session_id, s.status AS session_status, \
           s.pending_permission IS NOT NULL AS pending_permission, \
           s.pending_questions IS NOT NULL AS pending_question, \
           s.runtime_provider, s.model \
         FROM activity a \
         JOIN features f ON f.id = a.feature_id \
         LEFT JOIN agent_sessions s ON s.id = ( \
           SELECT c.id FROM agent_sessions c WHERE c.feature_id = f.id \
           ORDER BY c.pending_questions IS NOT NULL OR c.pending_permission IS NOT NULL DESC, \
                    c.status = 'running' DESC, c.id DESC LIMIT 1) \
         LEFT JOIN feature_settings wt ON wt.feature_id = f.id AND wt.key = 'worktree_path' \
         LEFT JOIN feature_settings wb ON wb.feature_id = f.id AND wb.key = 'worktree_branch' \
         LEFT JOIN feature_settings fb ON fb.feature_id = f.id AND fb.key = 'feature_branch' \
         LEFT JOIN feature_settings rb \
           ON rb.feature_id = f.id AND rb.key = 'worktree_reuse_branch' \
         WHERE 1 = 1",
    );
    if let Some(since) = &filters.active_since {
        query
            .push(" AND a.last_activity_at >= ")
            .push_bind(since.clone());
    }
    if let Some((activity, id)) = &filters.before {
        query
            .push(" AND (a.last_activity_at, f.id) < (")
            .push_bind(activity.clone())
            .push(", ")
            .push_bind(*id)
            .push(")");
    }
    query
        .push(" ORDER BY a.last_activity_at DESC, f.id DESC LIMIT ")
        .push_bind(filters.limit + 1);
    query
}

fn conversation_json(row: ConversationRow) -> Value {
    let pending_gate = derive_status_from_db(DbStatusInputs {
        status_col: row.session_status.as_deref().unwrap_or_default(),
        pending_permission: row.pending_permission,
        pending_question: row.pending_question,
    })
    .kind;
    let session = row.session_id.zip(row.session_status).map(|(id, status)| {
        json!({
            "id": id,
            "turn_state": turn_state(&status, row.pending_permission, row.pending_question),
            "status": status,
            "provider": row.runtime_provider,
            "model": row.model,
        })
    });
    json!({
        "id": row.id,
        "title": row.title,
        "label": row.label,
        "archived": row.archived,
        "pending_gate": pending_gate,
        "last_activity_at": row.last_activity_at,
        "worktree_path": row.worktree_path,
        "branch": row.branch,
        "session": session,
    })
}

/// An optional argument, refused when it has the wrong type: read as absent, a
/// filter would silently list something else.
fn optional<'a, T>(
    args: &'a Value,
    key: &str,
    read: impl Fn(&'a Value) -> Option<T>,
) -> Result<Option<T>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => read(value)
            .map(Some)
            .ok_or_else(|| format!("Invalid parameter '{key}': {value}")),
    }
}

fn utc_timestamp(value: &str) -> Result<String, String> {
    let naive = |format| NaiveDateTime::parse_from_str(value, format).map(|time| time.and_utc());
    DateTime::parse_from_rfc3339(value)
        .map(|time| time.with_timezone(&Utc))
        .or_else(|_| naive("%Y-%m-%dT%H:%M:%S"))
        .or_else(|_| naive("%Y-%m-%d %H:%M:%S"))
        .or_else(|_| {
            NaiveDate::parse_from_str(value, "%Y-%m-%d")
                .map(|day| day.and_time(chrono::NaiveTime::MIN).and_utc())
        })
        .map(|time| time.format(ISO_CHRONO).to_string())
        .map_err(|_| {
            format!("Invalid parameter 'active_since': expected an ISO 8601 date or time, got {value:?}")
        })
}

fn cursor(args: &Value) -> Result<Option<(String, i64)>, String> {
    optional(args, "cursor", |cursor| {
        Some((
            cursor.get("before_activity_at")?.as_str()?.to_string(),
            cursor.get("before_conversation_id")?.as_i64()?,
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_db::migrated_pool;
    use crate::tools::{project, project_compare, project_tail, session_outcomes, workspace};

    /// The caller's project 1 with an open worker waiting on a permission, a
    /// labelled idle conversation, one never started and an archived one; and
    /// project 2 with one conversation.
    async fn ctx() -> McpContext {
        let pool = migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'Alpha', '/a'), (2, 'Beta', '/b');
             INSERT INTO features (id, project_id, title, status, label, created_at) VALUES
               (10, 1, 'Caller', 'active', NULL, '2026-06-01 08:00:00'),
               (11, 1, 'Worker', 'active', NULL, '2026-06-01 08:00:00'),
               (12, 1, 'Reviewed', 'active', 'Review', '2026-06-01 08:00:00'),
               (13, 1, 'Never started', 'active', NULL, '2026-06-02 08:00:00'),
               (14, 1, 'Merged', 'archived', 'Done', '2026-06-01 08:00:00'),
               (20, 2, 'Elsewhere', 'active', 'Other', '2026-06-01 08:00:00');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status, pending_permission) VALUES
               (100, 10, 'session', 'running', NULL),
               (110, 11, 'session', 'paused', '{}'),
               (111, 11, 'session', 'completed', NULL),
               (120, 12, 'session', 'completed', NULL),
               (140, 14, 'session', 'completed', NULL),
               (200, 20, 'session', 'completed', NULL);
             INSERT INTO agent_messages (session_id, role, message_type, content, created_at) VALUES
               (100, 'user', 'text', 'go', '2026-06-05 10:00:00'),
               (110, 'user', 'text', 'work', '2026-06-03 10:00:00'),
               (110, 'assistant', 'text', 'may I?', '2026-06-04T10:00:00.250Z'),
               (120, 'assistant', 'text', 'done', '2026-06-03 09:00:00'),
               (140, 'assistant', 'text', 'merged', '2026-06-06 09:00:00');
             INSERT INTO feature_settings (feature_id, key, value) VALUES
               (11, 'worktree_path', '/a/wt'),
               (11, 'worktree_branch', 'feature/worker'),
               (12, 'worktree_reuse_branch', 'feature/reused'),
               (13, 'feature_branch', 'feature/from-branch');",
        )
        .execute(&pool)
        .await
        .unwrap();
        McpContext::builder()
            .read_pool(pool)
            .feature_id(10)
            .source_session_id(100)
            .build()
    }

    fn ids(body: &Value) -> Vec<i64> {
        let rows = body["conversations"].as_array().unwrap();
        rows.iter().map(|row| row["id"].as_i64().unwrap()).collect()
    }

    #[tokio::test]
    async fn lists_the_open_conversations_of_the_callers_project_with_their_state() {
        let body = list_conversations(&ctx().await, &json!({})).await.unwrap();

        assert_eq!(ids(&body), [10, 11, 12, 13]);
        assert_eq!(body["labels"], json!(["Done", "Review"]));
        assert_eq!(body["next_cursor"], Value::Null);
        let rows = &body["conversations"];
        assert_eq!(rows[0]["session"]["turn_state"], "working");
        // The session waiting on the gate, not the latest one.
        assert_eq!(
            rows[1],
            json!({
                "id": 11,
                "title": "Worker",
                "label": null,
                "archived": false,
                "pending_gate": "permission",
                "last_activity_at": "2026-06-04T10:00:00Z",
                "worktree_path": "/a/wt",
                "branch": "feature/worker",
                "session": {
                    "id": 110,
                    "status": "paused",
                    "turn_state": "awaiting_permission",
                    "provider": null,
                    "model": null,
                },
            })
        );
        assert_eq!(rows[2]["label"], "Review");
        assert_eq!(rows[2]["branch"], "feature/reused");
        assert_eq!(rows[3]["session"], Value::Null);
        assert_eq!(rows[3]["branch"], "feature/from-branch");
        assert_eq!(rows[3]["last_activity_at"], "2026-06-02T08:00:00Z");
    }

    #[tokio::test]
    async fn filters_by_project_archive_and_activity() {
        let ctx = ctx().await;
        // Not started yet: no filter shows it.
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status) VALUES (15, 1, '', 'provisional')",
        )
        .execute(&ctx.read_pool)
        .await
        .unwrap();
        for (args, expected) in [
            (json!({ "project_id": 2 }), vec![20]),
            (
                json!({ "include_archived": true }),
                vec![14, 10, 11, 12, 13],
            ),
            (json!({ "active_since": "2026-06-04" }), vec![10, 11]),
            (
                json!({ "active_since": "2026-06-04T12:00:00+02:00" }),
                vec![10, 11],
            ),
            (json!({ "active_since": "2026-06-04 10:00:01" }), vec![10]),
            (json!({ "active_since": " " }), vec![10, 11, 12, 13]),
        ] {
            let body = list_conversations(&ctx, &args).await.unwrap();
            assert_eq!(ids(&body), expected, "{args}");
        }
    }

    #[tokio::test]
    async fn pages_through_every_conversation_once() {
        let ctx = ctx().await;
        let mut args = json!({ "limit": 2, "include_archived": true });
        let mut seen = Vec::new();
        loop {
            let body = list_conversations(&ctx, &args).await.unwrap();
            seen.extend(ids(&body));
            if body["next_cursor"].is_null() {
                break;
            }
            args["cursor"] = body["next_cursor"].clone();
        }
        assert_eq!(seen, [14, 10, 11, 12, 13]);
    }

    #[tokio::test]
    async fn refuses_an_argument_it_cannot_read() {
        let ctx = ctx().await;
        for (args, named) in [
            (json!({ "project_id": 99 }), "Project 99"),
            (json!({ "project_id": "1" }), "project_id"),
            (json!({ "include_archived": "yes" }), "include_archived"),
            (json!({ "active_since": "yesterday" }), "active_since"),
            (json!({ "active_since": 1_780_000_000 }), "active_since"),
            (json!({ "cursor": { "before_message_id": 1 } }), "cursor"),
        ] {
            let error = list_conversations(&ctx, &args).await.unwrap_err();
            assert!(error.contains(named), "{args}: {error}");
        }
    }

    /// A conversation not started yet is nobody's to read, by its session's id
    /// either: another conversation's still is.
    #[tokio::test]
    async fn no_tool_reads_a_conversation_not_started_yet() {
        let ctx = std::sync::Arc::new(ctx().await);
        sqlx::raw_sql(
            "INSERT INTO features (id, project_id, title, status) VALUES (15, 1, '', 'provisional');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status) \
             VALUES (150, 15, 'session', 'idle');",
        )
        .execute(&ctx.read_pool)
        .await
        .unwrap();
        for (id, is_found) in [(120, true), (150, false)] {
            let one = json!({ "session_id": id });
            let several = json!({ "session_ids": [id] });
            let pair = json!({ "left_session_id": 100, "right_session_id": id });
            let read = [
                project_tail::read_session_tail(&ctx, &one).await,
                project_compare::compare_sessions(&ctx, &pair).await,
                workspace::read_session(&ctx, &one).await,
                session_outcomes::workspace_outcomes(&ctx, &several, 100).await,
            ];
            for (index, result) in read.into_iter().enumerate() {
                let said = result.map_or_else(|error| error, |body| body.to_string());
                assert_eq!(!said.contains("was not found"), is_found, "{index}: {said}");
            }
            let scoped = project::ensure_current_project_session(&ctx, id, 1).await;
            assert_eq!(scoped.is_ok(), is_found);
        }
    }
}
