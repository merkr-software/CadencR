//! `get_feature_agent_state` — the main hydration query for the agent
//! workspace. Per-session message-fetching is delegated to
//! `feature_state_fetch`; block capping/trimming lives in `pagination`.
use super::super::models::*;
use super::feature_state_build::build_session_state;
use super::feature_state_fetch::{
    fetch_full_messages, todo_fetch_session_ids, todos_from_full_messages, FullMessagesResult,
};
use super::incremental_fetch::{fetch_incremental_data, IncrementalData};
use super::latest_todos::fetch_latest_todos;
use super::origins::attach_message_origins;
use super::subagent_calls::mark_subagent_calls;
use super::SESSION_SELECT;
use crate::error::AppError;
use sqlx::{AssertSqlSafe, SqlitePool};
use std::collections::HashMap;
pub async fn get_feature_agent_state(
    pool: &SqlitePool,
    feature_id: i64,
    after_message_ids: Option<HashMap<i64, i64>>,
    after_content_revisions: Option<HashMap<i64, i64>>,
    limit: Option<i64>,
    before_message_ids: Option<HashMap<i64, i64>>,
) -> Result<FeatureAgentStateResponse, AppError> {
    let request = AgentStateRequest::builder()
        .maybe_after_message_ids(after_message_ids)
        .maybe_after_content_revisions(after_content_revisions)
        .maybe_limit(limit)
        .maybe_before_message_ids(before_message_ids)
        .build();
    load_feature_agent_state(pool, feature_id, request).await
}

/// What one `agent-state` read asks for, per session id. `after_*` and
/// `before_*` pick the page (incremental, older, or the latest when neither is
/// set for a session); `until_*` and `since_*` are exclusive bounds that keep
/// an `after` or a `before` page inside a gap of the client's history, so it
/// never re-reads messages the client already holds on the gap's far side.
/// (Consecutive text rows are joined into one block per page: a page running
/// into loaded rows would repeat their text under another block id.)
#[derive(Debug, Default, bon::Builder)]
pub struct AgentStateRequest {
    pub after_message_ids: Option<HashMap<i64, i64>>,
    pub after_content_revisions: Option<HashMap<i64, i64>>,
    pub limit: Option<i64>,
    pub before_message_ids: Option<HashMap<i64, i64>>,
    #[builder(default)]
    pub until_message_ids: HashMap<i64, i64>,
    #[builder(default)]
    pub since_message_ids: HashMap<i64, i64>,
    /// Only this session of the feature; every session when unset.
    pub session_id: Option<i64>,
}

pub async fn load_feature_agent_state(
    pool: &SqlitePool,
    feature_id: i64,
    request: AgentStateRequest,
) -> Result<FeatureAgentStateResponse, AppError> {
    let AgentStateRequest {
        after_message_ids,
        after_content_revisions,
        limit,
        before_message_ids,
        until_message_ids,
        since_message_ids,
        session_id,
    } = request;
    // One session is looked up by its primary key; the feature's sessions scan.
    let sessions = match session_id {
        Some(session_id) => {
            let sql =
                format!("{SESSION_SELECT} FROM agent_sessions WHERE id = ? AND feature_id = ?");
            sqlx::query_as::<_, AgentSessionRow>(AssertSqlSafe(sql))
                .bind(session_id)
                .bind(feature_id)
                .fetch_all(pool)
                .await?
        }
        None => {
            let sql = format!(
                "{SESSION_SELECT} FROM agent_sessions WHERE feature_id = ? ORDER BY id ASC"
            );
            sqlx::query_as::<_, AgentSessionRow>(AssertSqlSafe(sql))
                .bind(feature_id)
                .fetch_all(pool)
                .await?
        }
    };
    if sessions.is_empty() {
        return Ok(FeatureAgentStateResponse {
            sessions: vec![],
            image_sizes: vec![],
        });
    }
    let after_map = after_message_ids.unwrap_or_default();
    let after_revision_map = after_content_revisions.unwrap_or_default();
    let before_map = before_message_ids.unwrap_or_default();
    // Split sessions into full-fetch vs incremental
    let mut full_fetch_ids: Vec<i64> = Vec::new();
    let mut incremental_fetches: Vec<(i64, i64)> = Vec::new(); // (session_id, after_id)
    for s in &sessions {
        match after_map.get(&s.id).copied() {
            Some(after_id) if after_id > 0 => incremental_fetches.push((s.id, after_id)),
            _ => full_fetch_ids.push(s.id),
        }
    }
    // OpenCode HTTP-server hydration used to run here. Removed with the
    // removed long-lived transport: ACP sessions are subprocess-scoped and
    // there's no remote server to query for child-session messages once
    // the session ends. If parent/child relationships need to be
    // recovered post-shutdown for ACP, add a database-backed hydration
    // path here — do not bring back an HTTP fetch.
    let (full_result, incremental_result) = tokio::try_join!(
        fetch_full_messages(
            pool,
            &full_fetch_ids,
            limit,
            &before_map,
            &since_message_ids
        ),
        fetch_incremental_data(
            pool,
            &incremental_fetches,
            &after_revision_map,
            &until_message_ids,
            &sessions,
        )
    )?;
    let FullMessagesResult {
        messages: mut full_messages,
        has_more: has_more_map,
        oldest_message_id: oldest_message_id_map,
    } = full_result;
    let IncrementalData {
        messages: mut incremental_messages,
        updated_tool_calls,
        revision_cursors,
        revision_has_more,
        message_has_more,
        message_cursors,
    } = incremental_result;
    attach_message_origins(pool, &mut full_messages).await?;
    attach_message_origins(pool, &mut incremental_messages).await?;
    mark_subagent_calls(pool, &mut full_messages).await?;
    mark_subagent_calls(pool, &mut incremental_messages).await?;
    let mut todos_by_session = if limit.is_none() && before_map.is_empty() {
        todos_from_full_messages(&full_messages)
    } else {
        HashMap::new()
    };
    let include_full_fetch_todos = limit.is_some() && before_map.is_empty();
    let todo_fetch_ids = todo_fetch_session_ids(
        &full_fetch_ids,
        include_full_fetch_todos,
        &incremental_messages,
        &updated_tool_calls,
    );
    todos_by_session.extend(fetch_latest_todos(pool, &todo_fetch_ids).await?);
    let session_states: Vec<SessionState> = sessions
        .into_iter()
        .map(|s| {
            // `remove` moves the Vec<AgentMessageRow> out — each sid is consumed
            // exactly once, so we save a per-session clone of every fetched row.
            let (is_incremental, msgs) = match incremental_messages.remove(&s.id) {
                Some(m) => (true, m),
                None => (false, full_messages.remove(&s.id).unwrap_or_default()),
            };
            build_session_state()
                .s(s)
                .msgs(msgs)
                .is_incremental(is_incremental)
                .revision_cursors(&revision_cursors)
                .revision_has_more(&revision_has_more)
                .message_has_more(&message_has_more)
                .message_cursors(&message_cursors)
                .after_map(&after_map)
                .updated_tool_calls(&updated_tool_calls)
                .todos_by_session(&mut todos_by_session)
                .has_more_map(&has_more_map)
                .oldest_message_id_map(&oldest_message_id_map)
                .call()
        })
        .collect();
    Ok(FeatureAgentStateResponse {
        sessions: session_states,
        image_sizes: vec![],
    })
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;

    #[tokio::test]
    async fn test_get_feature_agent_state_basic() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let feature_id = fid.0;

        let session_id = insert_session(&pool, feature_id, "completed").await;
        insert_message(&pool, session_id, "text", "hello", None, None, None).await;

        let state = get_feature_agent_state(&pool, feature_id, None, None, None, None)
            .await
            .unwrap();
        assert_eq!(state.sessions.len(), 1);
        let s = &state.sessions[0];
        assert_eq!(s.session_db_id, session_id);
        assert_eq!(s.blocks.len(), 1);
        assert_eq!(s.blocks[0].content, "hello");
    }

    #[tokio::test]
    async fn a_page_comes_with_the_sizes_of_the_images_its_replies_show() {
        let pool = setup_test_db().await;
        let feature_id = insert_feature(&pool).await;
        let session_id = insert_session(&pool, feature_id, "completed").await;
        let dir = tempfile::tempdir().unwrap();
        let shot = |name: &str, width: u32| {
            let path = dir.path().join(name);
            let image = cadencr_plugin_core::raster::test_support::png(width, 600);
            std::fs::write(&path, image).unwrap();
            path.display().to_string()
        };
        let (shown, read) = (shot("shown.png", 1200), shot("read.png", 50));
        let gone = dir.path().join("gone.png").display().to_string();
        let reply = format!("![after]({shown}) ![gone]({gone}) ![web](https://example.com/a.png)");
        let listing = format!("![not shown]({read})");
        insert_message(&pool, session_id, "text", &reply, None, None, None).await;
        insert_message(&pool, session_id, "tool_result", &listing, None, None, None).await;

        let state = get_feature_agent_state(&pool, feature_id, None, None, None, None)
            .await
            .unwrap();
        let sizes = crate::sessions::agent_image_sizes::shown_image_sizes(
            &pool,
            feature_id,
            &state.sessions,
        )
        .await;
        let expected = AgentImageSize {
            src: shown,
            width: 1200,
            height: 600,
        };
        assert_eq!(sizes, [expected]);
    }

    #[tokio::test]
    async fn incremental_revision_returns_late_tool_edit_once() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let session_id = insert_session(&pool, fid.0, "completed").await;
        let call_id = insert_message(
            &pool,
            session_id,
            "tool_call",
            r#"{"path":"before"}"#,
            Some("Read"),
            Some("tool-1"),
            None,
        )
        .await;
        let result_id = insert_message(
            &pool,
            session_id,
            "tool_result",
            "done",
            None,
            Some("tool-1"),
            None,
        )
        .await;

        // A full assistant-message reconciliation can refine tool arguments
        // after the result row already sits behind the message-id cursor.
        sqlx::query("UPDATE agent_messages SET content = ? WHERE id = ?")
            .bind(r#"{"path":"after"}"#)
            .bind(call_id)
            .execute(&pool)
            .await
            .unwrap();

        let after = HashMap::from([(session_id, result_id)]);
        let revisions = HashMap::from([(session_id, 0)]);
        let changed = get_feature_agent_state(
            &pool,
            fid.0,
            Some(after.clone()),
            Some(revisions),
            None,
            None,
        )
        .await
        .unwrap();
        let session = &changed.sessions[0];
        assert!(session.blocks.is_empty());
        assert_eq!(session.max_content_revision, Some(1));
        assert_eq!(
            session
                .tool_call_updates
                .as_ref()
                .and_then(|updates| updates.get(&format!("msg-{call_id}")))
                .map(String::as_str),
            Some(r#"{"path":"after"}"#)
        );

        let unchanged = get_feature_agent_state(
            &pool,
            fid.0,
            Some(after),
            Some(HashMap::from([(session_id, 1)])),
            None,
            None,
        )
        .await
        .unwrap();
        assert!(unchanged.sessions[0].tool_call_updates.is_none());
    }

    #[tokio::test]
    async fn get_feature_agent_state_hydrates_message_origins() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let session_id = insert_session(&pool, fid.0, "completed").await;
        let msg_id = insert_message(
            &pool,
            session_id,
            "user_message",
            "delegated",
            None,
            None,
            None,
        )
        .await;
        sqlx::query(
            "INSERT INTO agent_message_origins
             (message_id, origin_kind, source_session_id, note)
             VALUES (?, 'session_generated', 123, 'helper prompt')",
        )
        .bind(msg_id)
        .execute(&pool)
        .await
        .unwrap();

        let state = get_feature_agent_state(&pool, fid.0, None, None, None, None)
            .await
            .unwrap();

        let origin = state.sessions[0].blocks[0].origin.as_ref().expect("origin");
        assert_eq!(origin.origin_kind, "session_generated");
        assert_eq!(origin.source_session_id, Some(123));
        assert_eq!(origin.note.as_deref(), Some("helper prompt"));
    }

    #[tokio::test]
    async fn test_get_feature_agent_state_incremental() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let feature_id = fid.0;

        let session_id = insert_session(&pool, feature_id, "running").await;
        let msg1 = insert_message(&pool, session_id, "text", "old message", None, None, None).await;
        let msg2 =
            insert_message(&pool, session_id, "text", " new message", None, None, None).await;

        // Fetch with after_message_ids = {session_id: msg1}
        let mut after = HashMap::new();
        after.insert(session_id, msg1);
        let state = get_feature_agent_state(&pool, feature_id, Some(after), None, None, None)
            .await
            .unwrap();
        assert_eq!(state.sessions.len(), 1);
        let s = &state.sessions[0];
        assert!(s.is_incremental);
        // Only the new message (msg2) should be in blocks
        assert_eq!(s.blocks.len(), 1);
        assert_eq!(s.blocks[0].content, " new message");
        assert_eq!(s.max_message_id, msg2);
    }

    #[tokio::test]
    async fn test_get_feature_agent_state_no_sessions() {
        let pool = setup_test_db().await;
        let state = get_feature_agent_state(&pool, 9999, None, None, None, None)
            .await
            .unwrap();
        assert!(state.sessions.is_empty());
    }

    #[tokio::test]
    async fn test_get_feature_agent_state_with_limit() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let feature_id = fid.0;
        let session_id = insert_session(&pool, feature_id, "completed").await;

        // Insert 5 messages
        for i in 0..5 {
            insert_message(
                &pool,
                session_id,
                "text",
                &format!("msg {}", i),
                None,
                None,
                None,
            )
            .await;
        }

        // Fetch with limit=3 — should get only the last 3 messages
        let state = get_feature_agent_state(&pool, feature_id, None, None, Some(3), None)
            .await
            .unwrap();
        let s = &state.sessions[0];
        assert!(s.has_more, "should indicate more messages exist");
        assert!(s.oldest_message_id.is_some());
        // With limit=3 and text merging, blocks may be fewer than 3,
        // but max_message_id should be the last message
        assert!(s.max_message_id > 0);
    }

    #[tokio::test]
    async fn test_get_feature_agent_state_with_before() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let feature_id = fid.0;
        let session_id = insert_session(&pool, feature_id, "completed").await;

        let mut msg_ids = Vec::new();
        for i in 0..5 {
            let id = insert_message(
                &pool,
                session_id,
                "tool_call",
                &format!("{{\"cmd\":\"{}\"}}", i),
                Some("Bash"),
                Some(&format!("tu-{}", i)),
                None,
            )
            .await;
            msg_ids.push(id);
        }

        // Fetch messages before msg_ids[3] with limit=2
        let mut before_map = HashMap::new();
        before_map.insert(session_id, msg_ids[3]);
        let state =
            get_feature_agent_state(&pool, feature_id, None, None, Some(2), Some(before_map))
                .await
                .unwrap();
        let s = &state.sessions[0];
        // Should get messages with id < msg_ids[3], limited to 2
        assert_eq!(s.blocks.len(), 2);
        assert!(s.has_more, "should have more messages before these");
    }

    #[tokio::test]
    async fn test_get_feature_agent_state_no_limit_no_has_more() {
        let pool = setup_test_db().await;
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let feature_id = fid.0;
        let session_id = insert_session(&pool, feature_id, "completed").await;

        insert_message(&pool, session_id, "text", "hello", None, None, None).await;

        // Fetch without limit — has_more should be false
        let state = get_feature_agent_state(&pool, feature_id, None, None, None, None)
            .await
            .unwrap();
        let s = &state.sessions[0];
        assert!(!s.has_more);
    }

    /// Six consecutive text rows, which a page joins into one block.
    async fn text_run(pool: &SqlitePool) -> (i64, i64, Vec<i64>) {
        let fid: (i64,) = sqlx::query_as("INSERT INTO features (title) VALUES ('f') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
        let session_id = insert_session(pool, fid.0, "completed").await;
        let mut ids = Vec::new();
        for n in 0..6 {
            ids.push(
                insert_message(
                    pool,
                    session_id,
                    "text",
                    &format!("t{n} "),
                    None,
                    None,
                    None,
                )
                .await,
            );
        }
        (fid.0, session_id, ids)
    }

    #[tokio::test]
    async fn bounded_after_page_stops_before_loaded_rows() {
        let pool = setup_test_db().await;
        let (feature_id, session_id, ids) = text_run(&pool).await;
        let request = AgentStateRequest::builder()
            .after_message_ids(HashMap::from([(session_id, ids[0])]))
            .after_content_revisions(HashMap::from([(session_id, i64::MAX)]))
            .until_message_ids(HashMap::from([(session_id, ids[3])]))
            .build();

        let state = load_feature_agent_state(&pool, feature_id, request)
            .await
            .unwrap();

        let s = &state.sessions[0];
        assert_eq!(s.blocks.len(), 1);
        assert_eq!(s.blocks[0].content, "t1 t2 ");
        assert_eq!(s.has_more_incremental_messages, Some(false));
        assert_eq!(s.max_message_id, ids[2]);
    }

    #[tokio::test]
    async fn bounded_before_page_stops_after_loaded_rows() {
        let pool = setup_test_db().await;
        let (feature_id, session_id, ids) = text_run(&pool).await;
        let request = AgentStateRequest::builder()
            .limit(100)
            .before_message_ids(HashMap::from([(session_id, ids[5])]))
            .since_message_ids(HashMap::from([(session_id, ids[2])]))
            .build();

        let state = load_feature_agent_state(&pool, feature_id, request)
            .await
            .unwrap();

        let s = &state.sessions[0];
        assert_eq!(s.blocks.len(), 1);
        assert_eq!(s.blocks[0].content, "t3 t4 ");
        assert!(!s.has_more, "the whole bounded range came back");
        assert_eq!(s.oldest_message_id, Some(ids[3]));
    }

    #[tokio::test]
    async fn session_filter_reads_only_that_session() {
        let pool = setup_test_db().await;
        let (feature_id, session_id, _) = text_run(&pool).await;
        let sibling = insert_session(&pool, feature_id, "completed").await;
        insert_message(&pool, sibling, "text", "sibling", None, None, None).await;
        let request = AgentStateRequest::builder()
            .limit(100)
            .session_id(sibling)
            .build();

        let state = load_feature_agent_state(&pool, feature_id, request)
            .await
            .unwrap();

        let ids: Vec<i64> = state.sessions.iter().map(|s| s.session_db_id).collect();
        assert_eq!(ids, vec![sibling]);
        assert_ne!(sibling, session_id);

        // Another feature's session is not this feature's to read.
        let (other_feature, other_session, _) = text_run(&pool).await;
        assert_ne!(other_feature, feature_id);
        let request = AgentStateRequest::builder()
            .limit(100)
            .session_id(other_session)
            .build();
        let state = load_feature_agent_state(&pool, feature_id, request)
            .await
            .unwrap();
        assert!(state.sessions.is_empty());
    }
}
