//! Small, self-contained session-level queries: list active sessions for a
//! feature and the live status snapshot used by the WS subscribe handler.
//!
//! The much larger `get_feature_agent_state` query lives in its own
//! `feature_state` module — together with its message-fetch helpers in
//! `feature_state_fetch` — to keep both files under the 400-line cap.

use sqlx::{AssertSqlSafe, SqlitePool};
use std::collections::HashMap;

use super::super::models::*;
use super::reply_preview::{cut, plain_excerpt, plain_text, written_excerpt};
use super::SESSION_SELECT;
use crate::error::AppError;

pub async fn get_sessions(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Vec<AgentSessionRow>, AppError> {
    let sql = format!("{SESSION_SELECT} FROM agent_sessions WHERE feature_id = ? ORDER BY id DESC");
    let rows = sqlx::query_as::<_, AgentSessionRow>(AssertSqlSafe(sql))
        .bind(feature_id)
        .fetch_all(pool)
        .await?;
    Ok(rows)
}

/// Per-session live status snapshot used by the WS subscribe handler to
/// hydrate (re)connecting clients. The result is keyed by `session_id`
/// (stringified for JSON-friendly serialization). Each entry is the full
/// derived [`SessionStatusSnapshotEntry`] minus `seq` — the snapshot wraps
/// these with the broadcaster's `current_seq()` at the moment of subscription.
///
/// Includes `status='paused'` rows that have a pending-input column set —
/// a workflow agent awaiting user input is persisted as `paused` but must
/// surface as Question. Plain-paused rows (no pending column) are excluded
/// so they don't resurrect as a fake "agent" turn.
pub async fn get_session_status_snapshot(
    pool: &SqlitePool,
) -> Result<HashMap<String, SessionStatusSnapshotEntry>, AppError> {
    let rows = sqlx::query_as::<_, SessionStatusSnapshotRow>(
        r#"SELECT id AS session_id,
                  feature_id,
                  status,
                  pending_permission IS NOT NULL AS pending_permission,
                  pending_questions IS NOT NULL AS pending_question,
                  COALESCE(
                      json_extract(
                          CASE WHEN json_valid(pending_questions)
                               THEN pending_questions ELSE '{}' END,
                          '$.request_id'
                      ),
                      json_extract(
                          CASE WHEN json_valid(pending_permission)
                               THEN pending_permission ELSE '{}' END,
                          '$.request_id'
                      )
                  ) AS request_id,
                  turn_started_at_ms,
                  turn_waiting_ms,
                  turn_waiting_since_ms,
                  turn_models
           FROM agent_sessions
           WHERE status = 'running'
              OR pending_questions IS NOT NULL
              OR pending_permission IS NOT NULL"#,
    )
    .fetch_all(pool)
    .await?;

    let mut result = HashMap::new();
    for row in rows {
        let derived = crate::domain::session_status::derive_status_from_db(
            crate::domain::session_status::DbStatusInputs {
                status_col: &row.status,
                pending_permission: row.pending_permission,
                pending_question: row.pending_question,
            },
        );
        // Idle entries get filtered: a snapshot only carries sessions
        // actively driving the UI. A session with `status='running'` and no
        // pending column is Agent; one with a pending column is Question;
        // an Idle slip-through here would just bloat the payload.
        if derived.is_idle() {
            continue;
        }
        result.insert(
            row.session_id.to_string(),
            SessionStatusSnapshotEntry {
                session_id: row.session_id,
                feature_id: row.feature_id,
                status: derived.status,
                kind: derived.kind,
                request_id: row.request_id,
                clock: crate::domain::session_status::TurnClock::restored(
                    row.turn_started_at_ms,
                    row.turn_waiting_ms,
                    row.turn_waiting_since_ms,
                    parse_turn_models(row.turn_models.as_deref()),
                ),
                compacting: false,
                running_subagents: 0,
            },
        );
    }
    Ok(result)
}

/// `agent_sessions.turn_models`: a JSON array of model ids. A malformed value
/// only loses the model names of a turn, never its status or timer.
pub(crate) fn parse_turn_models(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    serde_json::from_str(raw).unwrap_or_else(|error| {
        tracing::warn!(%error, raw, "ignoring malformed agent_sessions.turn_models");
        Vec::new()
    })
}

/// Max characters of an agent reply surfaced in a preview.
pub(super) const PREVIEW_MAX_CHARS: usize = 120;
/// Same for the messages in a sidebar row's details, which clamp them to a few lines.
pub(crate) const EXCERPT_MAX_CHARS: usize = 400;

/// The start of the agent's most recent text reply for a feature, cleaned for a
/// single-line preview (markdown syntax stripped, whitespace collapsed,
/// truncated with an ellipsis). Thinking blocks, tool calls and tool results
/// are excluded — only `role = 'assistant'` / `message_type = 'text'` rows.
/// `None` when the feature has no assistant prose yet. Shared by the desktop
/// notification endpoint, the Web Push dispatcher and the sidebar row summary
/// so all three render the same text.
pub async fn latest_assistant_preview(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<String>, AppError> {
    let content = latest_assistant_text(pool, feature_id).await?;
    Ok(content
        .map(|content| preview_snippet(&plain_text(&content, PREVIEW_MAX_CHARS), PREVIEW_MAX_CHARS))
        .filter(|preview| !preview.is_empty()))
}

/// The same message at more length and on its own lines, where there is room to
/// read it: the sidebar row's details. One made only of code shows that code.
pub async fn latest_assistant_excerpt(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<String>, AppError> {
    let content = latest_assistant_text(pool, feature_id).await?;
    Ok(content
        .map(|content| {
            let prose = plain_excerpt(&content, EXCERPT_MAX_CHARS);
            if prose.is_empty() {
                written_excerpt(&content, EXCERPT_MAX_CHARS)
            } else {
                prose
            }
        })
        .filter(|excerpt| !excerpt.is_empty()))
}

/// The last text the conversation's agent wrote itself: a sub-agent's is not
/// its word. Each session is walked back from its end, which stops within a
/// few rows; one order over all of them would read every text ever written.
/// `+`: with statistics SQLite would rather seek them by type, then sort them all.
const LATEST_ASSISTANT_TEXT_SQL: &str = r#"
SELECT content FROM agent_messages WHERE id = (
    SELECT max((
        SELECT m.id FROM agent_messages m
        WHERE m.session_id = s.id AND +m.role = 'assistant'
          AND +m.message_type = 'text' AND m.parent_tool_use_id IS NULL
          AND TRIM(m.content) <> ''
        ORDER BY m.id DESC LIMIT 1))
    FROM agent_sessions s WHERE s.feature_id = ?
)"#;

async fn latest_assistant_text(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Option<String>, AppError> {
    let content: Option<String> = sqlx::query_scalar(LATEST_ASSISTANT_TEXT_SQL)
        .bind(feature_id)
        .fetch_optional(pool)
        .await?;
    Ok(content)
}

/// Collapse whitespace and truncate to `max_chars` on a char boundary.
pub(crate) fn preview_snippet(content: &str, max_chars: usize) -> String {
    cut(
        content.split_whitespace().collect::<Vec<_>>().join(" "),
        max_chars,
    )
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;
    use crate::shared::test_query_plan::{pools_without_and_with_message_stats, query_plan};

    #[test]
    fn preview_snippet_collapses_whitespace_and_truncates() {
        assert_eq!(
            preview_snippet("  hello\n\n  world  ", PREVIEW_MAX_CHARS),
            "hello world"
        );
        let snippet = preview_snippet(&"a".repeat(200), PREVIEW_MAX_CHARS);
        assert!(snippet.ends_with('…'));
        // 120 kept chars + the ellipsis.
        assert_eq!(snippet.chars().count(), PREVIEW_MAX_CHARS + 1);
    }

    #[tokio::test]
    async fn previews_the_latest_reply_as_plain_text() {
        let pool = setup_test_db().await;
        let session_id = insert_session(&pool, 3, "idle").await;
        for content in ["Old reply", "## Done\n\nAll **green**."] {
            insert_message(&pool, session_id, "text", content, None, None, None).await;
        }

        let preview = latest_assistant_preview(&pool, 3).await.unwrap();

        assert_eq!(preview.as_deref(), Some("Done All green."));

        let excerpt = latest_assistant_excerpt(&pool, 3).await.unwrap();
        assert_eq!(excerpt.as_deref(), Some("Done\nAll green."));
    }

    #[tokio::test]
    async fn the_agents_last_text_is_its_own_over_every_session() {
        let pool = setup_test_db().await;
        let first = insert_session(&pool, 3, "running").await;
        let second = insert_session(&pool, 3, "idle").await;
        insert_message(&pool, second, "text", "Older", None, None, None).await;
        insert_message(
            &pool,
            first,
            "text",
            "I start a sub-agent",
            None,
            None,
            None,
        )
        .await;
        insert_message(&pool, first, "thinking", "Hmm", None, None, None).await;
        insert_message(&pool, first, "text", "I read", None, None, Some("toolu_1")).await;
        insert_message(&pool, first, "text", "  ", None, None, None).await;

        assert_eq!(
            latest_assistant_preview(&pool, 3).await.unwrap().as_deref(),
            Some("I start a sub-agent")
        );
        assert_eq!(latest_assistant_preview(&pool, 4).await.unwrap(), None);
    }

    #[tokio::test]
    async fn the_agents_last_text_is_found_from_the_end_of_each_session() {
        for pool in pools_without_and_with_message_stats().await {
            let details = query_plan(&pool, LATEST_ASSISTANT_TEXT_SQL).await;
            assert!(
                details.contains("idx_agent_messages_session_id_desc (session_id=?)"),
                "{details}"
            );
            assert!(!details.contains("TEMP B-TREE"), "{details}");
        }
    }

    #[tokio::test]
    async fn a_code_only_reply_has_no_preview() {
        let pool = setup_test_db().await;
        let session_id = insert_session(&pool, 3, "idle").await;
        insert_message(
            &pool,
            session_id,
            "text",
            "```sh\nls\n```",
            None,
            None,
            None,
        )
        .await;

        assert_eq!(latest_assistant_preview(&pool, 3).await.unwrap(), None);
        assert_eq!(
            latest_assistant_excerpt(&pool, 3).await.unwrap().as_deref(),
            Some("```sh\nls\n```")
        );
    }

    #[tokio::test]
    async fn test_get_sessions() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let feature_id = fid.0;

        insert_session(&pool, feature_id, "running").await;
        insert_session(&pool, feature_id, "completed").await;

        let sessions = get_sessions(&pool, feature_id).await.unwrap();
        assert_eq!(sessions.len(), 2);
    }

    #[tokio::test]
    async fn test_get_sessions_empty() {
        let pool = setup_test_db().await;
        let sessions = get_sessions(&pool, 9999).await.unwrap();
        assert!(sessions.is_empty());
    }

    #[tokio::test]
    async fn test_get_session_status_snapshot() {
        use crate::domain::session_status::{AgentStatus, PendingKind};

        let pool = setup_test_db().await;

        let mk_feature = |label: &'static str| {
            let pool = pool.clone();
            async move {
                let row: (i64,) =
                    sqlx::query_as("INSERT INTO features (title) VALUES (?) RETURNING id")
                        .bind(label)
                        .fetch_one(&pool)
                        .await
                        .unwrap();
                row.0
            }
        };

        let fid1 = mk_feature("f1").await;
        let fid2 = mk_feature("f2").await;
        let fid3 = mk_feature("f3").await;
        let fid5 = mk_feature("f5").await;

        // Feature 1: running session with pending_questions → Question/Question
        let sid1: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, pending_questions) \
             VALUES (?, 'main', 'running', '{\"request_id\":\"q-1\"}') RETURNING id",
        )
        .bind(fid1)
        .fetch_one(&pool)
        .await
        .unwrap();

        // Feature 2: running session without pending_* → Agent
        let sid2 = insert_session(&pool, fid2, "running").await;

        // Feature 3: PAUSED session with pending_permission → Question/Permission
        let sid3: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, pending_permission) \
             VALUES (?, 'main', 'paused', '{\"request_id\":\"r\"}') RETURNING id",
        )
        .bind(fid3)
        .fetch_one(&pool)
        .await
        .unwrap();

        // Feature 5: PAUSED session with no pending_* columns → excluded
        // (plain paused, not waiting for input — must not surface in the snapshot)
        let sid5 = insert_session(&pool, fid5, "paused").await;

        let states = get_session_status_snapshot(&pool).await.unwrap();

        let s1 = states.get(&sid1.to_string()).unwrap();
        assert_eq!(s1.status, AgentStatus::Question);
        assert_eq!(s1.kind, Some(PendingKind::Question));
        assert_eq!(s1.feature_id, fid1);
        assert_eq!(s1.request_id.as_deref(), Some("q-1"));

        let s2 = states.get(&sid2.to_string()).unwrap();
        assert_eq!(s2.status, AgentStatus::Agent);
        assert_eq!(s2.kind, None);
        assert_eq!(s2.request_id, None);

        // Paused + pending must surface as Question (this was the sidebar-blank bug).
        let s3 = states.get(&sid3.to_string()).unwrap();
        assert_eq!(s3.status, AgentStatus::Question);
        assert_eq!(s3.kind, Some(PendingKind::Permission));
        assert_eq!(s3.request_id.as_deref(), Some("r"));

        // Plain-paused must NOT appear (no pending → idle → filtered out).
        assert!(!states.contains_key(&sid5.to_string()));
    }
}
