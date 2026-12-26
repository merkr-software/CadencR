//! How several sessions ended, in one call: each one's state and last word.
//!
//! `project_read_session_outcomes` answers for the caller's project,
//! `workspace_read_session_outcomes` for any. A session that cannot be read
//! is reported in its place, so one wrong id does not hide the others.

use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::helpers::{lifecycle, not_in_project, require_session_ids, shares, turn_state};
use super::messages::DEFAULT_MAX_RETURNED_MESSAGE_CHARS;
use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::message_queries::{
    latest_assistant_text_through, latest_error_after, TranscriptText,
};

/// Longest error text returned: what failed, not a whole log.
const MAX_ERROR_CHARS: usize = 2_000;

#[derive(sqlx::FromRow)]
struct SessionRow {
    status: String,
    runtime_provider: Option<String>,
    model: Option<String>,
    pending_permission: bool,
    pending_question: bool,
    feature_id: i64,
    feature_title: String,
    project_id: i64,
    project_name: String,
}

struct Outcome {
    session: SessionRow,
    text: Option<TranscriptText>,
    /// Only one saved after `text`: an older one was answered since.
    error: Option<TranscriptText>,
}

pub(super) async fn project_outcomes(
    ctx: &McpContext,
    project_id: i64,
    args: &Value,
) -> Result<Value, String> {
    outcomes(
        &ctx.read_pool,
        &require_session_ids(args)?,
        Some(project_id),
        DEFAULT_MAX_RETURNED_MESSAGE_CHARS,
    )
    .await
}

pub(super) async fn workspace_outcomes(
    ctx: &McpContext,
    args: &Value,
    max_chars: usize,
) -> Result<Value, String> {
    outcomes(&ctx.read_pool, &require_session_ids(args)?, None, max_chars).await
}

async fn outcomes(
    pool: &SqlitePool,
    ids: &[i64],
    only_project: Option<i64>,
    max_chars: usize,
) -> Result<Value, String> {
    let mut read = Vec::with_capacity(ids.len());
    for &id in ids {
        read.push((id, read_outcome(pool, id, only_project).await?));
    }
    let sizes: Vec<usize> = read
        .iter()
        .map(|(_, outcome)| match outcome {
            Ok(Outcome {
                text: Some(text), ..
            }) => text.content.chars().count(),
            _ => 0,
        })
        .collect();
    let sessions: Vec<Value> = read
        .into_iter()
        .zip(shares(&sizes, max_chars))
        .map(|((id, outcome), share)| match outcome {
            Ok(outcome) => outcome_json(id, outcome, share),
            Err(error) => json!({ "session": { "id": id }, "error": error }),
        })
        .collect();
    Ok(json!({ "sessions": sessions }))
}

/// The outer error is a failed read; the inner one says why this session has
/// no outcome to give.
async fn read_outcome(
    pool: &SqlitePool,
    session_id: i64,
    only_project: Option<i64>,
) -> Result<Result<Outcome, String>, String> {
    let failed = |error: sqlx::Error| format!("Failed to read session {session_id}: {error}");
    let session: Option<SessionRow> = sqlx::query_as(
        "SELECT s.status, s.runtime_provider, s.model,
                s.pending_permission IS NOT NULL AS pending_permission,
                s.pending_questions IS NOT NULL AS pending_question,
                f.id AS feature_id, f.title AS feature_title,
                p.id AS project_id, p.name AS project_name
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         JOIN projects p ON p.id = f.project_id
         WHERE s.id = ?",
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await
    .map_err(failed)?;
    let Some(session) = session else {
        return Ok(Err(format!("Session {session_id} was not found")));
    };
    if let Some(project_id) = only_project.filter(|id| *id != session.project_id) {
        return Ok(Err(not_in_project(session_id, project_id)));
    }
    let text = latest_assistant_text_through(pool, session_id, i64::MAX)
        .await
        .map_err(failed)?;
    let after = text.as_ref().map_or(0, |text| text.id);
    let error = latest_error_after(pool, session_id, after)
        .await
        .map_err(failed)?;
    Ok(Ok(Outcome {
        session,
        text,
        error,
    }))
}

fn outcome_json(id: i64, outcome: Outcome, share: usize) -> Value {
    let Outcome {
        session,
        text,
        error,
    } = outcome;
    json!({
        "session": {
            "id": id,
            "status": session.status,
            "lifecycle": lifecycle(&session.status),
            "turn_state": turn_state(
                &session.status,
                session.pending_permission,
                session.pending_question,
            ),
            "provider": session.runtime_provider,
            "model": session.model
        },
        "feature": { "id": session.feature_id, "title": session.feature_title },
        "project": { "id": session.project_id, "name": session.project_name },
        "latest_assistant_text": text.map(|text| text_json(text, share)),
        "latest_error": error.map(|error| text_json(error, MAX_ERROR_CHARS))
    })
}

fn text_json(text: TranscriptText, max_chars: usize) -> Value {
    let cut = text.content.char_indices().nth(max_chars);
    json!({
        "message_id": text.id,
        "created_at": text.created_at,
        "text": cut.map_or(text.content.as_str(), |(end, _)| &text.content[..end]),
        "truncated": cut.is_some()
    })
}

#[cfg(test)]
mod tests {
    use super::outcomes;
    use serde_json::{json, Value};
    use sqlx::SqlitePool;

    async fn seeded() -> SqlitePool {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'here', '/tmp/a'), (2, 'there', '/tmp/b');
             INSERT INTO features (id, project_id, title) VALUES (1, 1, 'one'), (2, 1, 'two'), (3, 2, 'far');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status, pending_permission)
             VALUES (10, 1, 'session', 'completed', NULL), (11, 2, 'session', 'error', NULL),
                    (12, 3, 'session', 'paused', '{}'), (13, 2, 'session', 'running', NULL);
             INSERT INTO agent_messages (session_id, role, content, message_type, parent_tool_use_id, created_at)
             VALUES (10, 'assistant', 'draft', 'text', NULL, '2026-01-01 10:00:00'),
                    (10, 'assistant', 'old failure', 'error', NULL, '2026-01-01 10:01:00'),
                    (10, 'assistant', 'done: é', 'text', NULL, '2026-01-01 10:02:00'),
                    (10, 'assistant', 'from a sub-agent', 'text', 'toolu', '2026-01-01 10:03:00'),
                    (10, 'assistant', '{}', 'tool_call', NULL, '2026-01-01 10:04:00'),
                    (11, 'assistant', 'halfway', 'text', NULL, '2026-01-01 10:00:00'),
                    (11, 'assistant', 'quota exceeded', 'error', NULL, '2026-01-01 10:05:00'),
                    (11, 'assistant', 'sub-agent failure', 'error', 'toolu', '2026-01-01 10:06:00'),
                    (12, 'assistant', 'abroad', 'text', NULL, '2026-01-01 10:00:00');",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    async fn read(ids: &[i64], project: Option<i64>, max_chars: usize) -> Vec<Value> {
        let body = outcomes(&seeded().await, ids, project, max_chars)
            .await
            .unwrap();
        body["sessions"].as_array().unwrap().clone()
    }

    #[tokio::test]
    async fn each_session_gives_its_state_last_word_and_unanswered_error() {
        let sessions = read(&[11, 10, 13], Some(1), 1_000).await;
        assert_eq!(sessions[0]["session"]["lifecycle"], "error");
        assert_eq!(sessions[0]["latest_assistant_text"]["text"], "halfway");
        assert_eq!(sessions[0]["latest_error"]["text"], "quota exceeded");
        assert_eq!(sessions[1]["session"]["id"], 10);
        assert_eq!(sessions[1]["feature"]["title"], "one");
        let text = &sessions[1]["latest_assistant_text"];
        assert_eq!(text["text"], "done: é");
        assert_eq!(text["created_at"], "2026-01-01 10:02:00");
        assert_eq!(text["truncated"], false);
        assert_eq!(sessions[1]["latest_error"], Value::Null);
        assert_eq!(sessions[2]["session"]["turn_state"], "working");
        assert_eq!(sessions[2]["latest_assistant_text"], Value::Null);
    }

    #[tokio::test]
    async fn a_session_out_of_reach_does_not_hide_the_others() {
        let sessions = read(&[12, 99, 10], Some(1), 1_000).await;
        for (index, reason) in [(0, "does not belong"), (1, "was not found")] {
            let error = sessions[index]["error"].as_str().unwrap();
            assert!(error.contains(reason), "{error}");
            assert!(sessions[index].get("latest_assistant_text").is_none());
        }
        assert_eq!(sessions[2]["latest_assistant_text"]["text"], "done: é");

        let anywhere = read(&[12], None, 1_000).await;
        assert_eq!(anywhere[0]["project"], json!({ "id": 2, "name": "there" }));
        assert_eq!(anywhere[0]["session"]["turn_state"], "awaiting_permission");
        assert_eq!(anywhere[0]["latest_assistant_text"]["text"], "abroad");
    }

    #[tokio::test]
    async fn long_texts_share_what_the_short_ones_leave() {
        let sessions = read(&[10, 11], Some(1), 10).await;
        let text = |index: usize| &sessions[index]["latest_assistant_text"];
        assert_eq!(
            (&text(0)["text"], &text(0)["truncated"]),
            (&json!("done:"), &json!(true))
        );
        assert_eq!(text(1)["text"], "halfw");
    }
}
