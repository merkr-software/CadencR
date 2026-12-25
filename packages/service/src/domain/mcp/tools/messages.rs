use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool};

use super::message_search::{MATCHED_ID, MATCHED_MESSAGES};
use super::workspace_args::push_string_filter;

pub const DEFAULT_MAX_RETURNED_MESSAGE_CHARS: usize = 100_000;

#[derive(FromRow)]
pub struct MessageRow {
    pub id: i64,
    pub role: String,
    pub message_type: String,
    pub content: String,
    pub tool_name: Option<String>,
    pub created_at: String,
    pub origin_kind: Option<String>,
    pub source_session_id: Option<i64>,
    pub source_feature_id: Option<i64>,
    pub source_project_id: Option<i64>,
    pub source_message_id: Option<i64>,
    pub origin_note: Option<String>,
    pub origin_created_at: Option<String>,
}

pub fn cap_message_content(
    mut messages: Vec<MessageRow>,
    max_chars: usize,
) -> (Vec<MessageRow>, usize, bool) {
    let mut remaining = max_chars;
    let mut returned = 0;
    let mut truncated = false;
    for message in &mut messages {
        let original_len = message.content.chars().count();
        let allowed = remaining.min(original_len);
        if allowed < original_len {
            message.content = message.content.chars().take(allowed).collect();
            truncated = true;
        }
        remaining -= allowed;
        returned += allowed;
    }
    (messages, returned, truncated)
}

/// Attached to every full-text search result so a caller can tell an empty
/// result set from an unsearchable one.
///
/// `tool_result` rows are deliberately excluded from `agent_messages_fts`
/// (migration `20260803122000`) — they were 76% of the index. Without this note
/// a search for a string that only ever appeared in command output returns zero
/// hits and looks like the string was never there, which is a different and much
/// more misleading answer than "that content isn't indexed".
pub const TOOL_RESULTS_NOT_INDEXED: &str =
    "tool_result content is not full-text indexed; searches match user, assistant, thinking, \
     tool_call and tool_error messages. Read a session's messages directly to see tool output.";

pub fn fts_literal_query(query: &str) -> Option<String> {
    let query = query.trim();
    if query.is_empty() {
        return None;
    }
    Some(format!("\"{}\"", query.replace('"', "\"\"")))
}

const SELECT_MESSAGES: &str =
    "SELECT m.id, m.role, m.message_type, m.content, m.tool_name, m.created_at,
            o.origin_kind, o.source_session_id, o.source_feature_id, o.source_project_id,
            o.source_message_id, o.note AS origin_note, o.created_at AS origin_created_at
     FROM ";
const ORIGIN_JOIN: &str = " LEFT JOIN agent_message_origins o ON o.message_id = m.id";

/// Reads the messages of one session, oldest first; only those matching `query`
/// (see [`fts_literal_query`]) when there is one.
#[derive(bon::Builder)]
pub(super) struct SessionMessages<'a> {
    session_id: i64,
    after_message_id: i64,
    before_message_id: Option<i64>,
    limit: i64,
    query: Option<&'a str>,
    #[builder(default)]
    roles: &'a [String],
    #[builder(default)]
    message_types: &'a [String],
}

impl SessionMessages<'_> {
    pub(super) async fn fetch(&self, pool: &SqlitePool) -> Result<Vec<MessageRow>, sqlx::Error> {
        self.select().build_query_as().fetch_all(pool).await
    }

    fn select(&self) -> QueryBuilder<Sqlite> {
        let mut builder = QueryBuilder::new("");
        let message_id = if let Some(query) = self.query {
            builder.push(
                "WITH in_range AS NOT MATERIALIZED (SELECT m.id FROM agent_messages m WHERE ",
            );
            self.push_range(&mut builder);
            builder
                .push(") ")
                .push(SELECT_MESSAGES)
                .push(MATCHED_MESSAGES)
                .push(ORIGIN_JOIN);
            // The bounds skip the matches of other periods inside the index,
            // and the list those of other sessions without reading their rows
            // (`+` keeps FTS5 from looking up every one of these ids instead).
            // FTS5 takes a NULL bound for no bound: an empty range ends at -1.
            builder
                .push(
                    " WHERE agent_messages_fts.rowid >= (SELECT MIN(id) FROM in_range)
                      AND agent_messages_fts.rowid <= COALESCE((SELECT MAX(id) FROM in_range), -1)
                      AND +agent_messages_fts.rowid IN (SELECT id FROM in_range)
                      AND agent_messages_fts MATCH ",
                )
                .push_bind(query.to_owned());
            MATCHED_ID
        } else {
            builder
                .push(SELECT_MESSAGES)
                .push("agent_messages m")
                .push(ORIGIN_JOIN)
                .push(" WHERE ");
            self.push_range(&mut builder);
            "m.id"
        };
        push_string_filter(&mut builder, "m.role", self.roles);
        push_string_filter(&mut builder, "m.message_type", self.message_types);
        builder.push(" ORDER BY ").push(message_id);
        builder.push(" ASC LIMIT ").push_bind(self.limit);
        builder
    }

    fn push_range(&self, builder: &mut QueryBuilder<Sqlite>) {
        builder.push("m.session_id = ").push_bind(self.session_id);
        builder
            .push(" AND m.id > ")
            .push_bind(self.after_message_id);
        if let Some(before_message_id) = self.before_message_id {
            builder.push(" AND m.id < ").push_bind(before_message_id);
        }
    }
}

pub fn messages_json(
    messages: &[MessageRow],
    include_metadata: bool,
    include_tool_details: bool,
) -> Vec<serde_json::Value> {
    messages
        .iter()
        .map(|message| message_json(message, include_metadata, include_tool_details))
        .collect()
}

fn message_json(
    message: &MessageRow,
    include_metadata: bool,
    include_tool_details: bool,
) -> serde_json::Value {
    let omit_content = !include_tool_details && is_tool_detail_message(message);
    let mut value = json!({
        "id": message.id,
        "role": message.role,
        "message_type": message.message_type,
        "content": if omit_content { serde_json::Value::Null } else { json!(message.content) },
        "content_omitted": omit_content,
        "tool_name": message.tool_name,
        "created_at": message.created_at
    });
    if include_metadata {
        value["origin"] = origin_json(message);
    }
    value
}

fn is_tool_detail_message(message: &MessageRow) -> bool {
    message.role == "tool" || matches!(message.message_type.as_str(), "tool_call" | "tool_result")
}

fn origin_json(message: &MessageRow) -> serde_json::Value {
    match message.origin_kind.as_deref() {
        Some(origin_kind) => json!({
            "origin_kind": origin_kind,
            "source_session_id": message.source_session_id,
            "source_feature_id": message.source_feature_id,
            "source_project_id": message.source_project_id,
            "source_message_id": message.source_message_id,
            "note": message.origin_note,
            "created_at": message.origin_created_at
        }),
        None => serde_json::Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use sqlx::SqlitePool;

    use super::{fts_literal_query, SessionMessages};
    use crate::domain::mcp::tools::message_search::tests::assert_walk_the_text_index;
    use crate::shared::test_db::migrated_pool;

    #[test]
    fn fts_literal_query_quotes_special_syntax() {
        assert_eq!(
            fts_literal_query(r#"foo "bar" OR baz*"#).as_deref(),
            Some(r#""foo ""bar"" OR baz*""#)
        );
    }

    /// Two sessions whose messages alternate, so neither owns a range of ids.
    async fn pool_with_interleaved_sessions() -> SqlitePool {
        let pool = migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (901, 'a', '/a');
             INSERT INTO features (id, project_id, title) VALUES (911, 901, 'f');
             INSERT INTO agent_sessions (id, feature_id, agent_type)
                 VALUES (1, 911, 'session'), (2, 911, 'session'), (3, 911, 'session');
             INSERT INTO agent_messages (id, session_id, role, message_type, content) VALUES
                 (10, 1, 'user', 'user_message', 'needle one'),
                 (11, 2, 'user', 'user_message', 'needle of the other session'),
                 (12, 1, 'assistant', 'text', 'nothing'),
                 (13, 1, 'assistant', 'text', 'needle two'),
                 (14, 2, 'assistant', 'text', 'needle of the other session'),
                 (15, 1, 'assistant', 'tool_call', 'needle three');",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    #[tokio::test]
    async fn a_session_search_returns_its_own_matches_oldest_first() {
        let pool = pool_with_interleaved_sessions().await;
        let needle = fts_literal_query("needle");
        let read = async |session: i64,
                          after: i64,
                          before: Option<i64>,
                          limit: i64,
                          query: Option<&str>,
                          types: &[String]| {
            SessionMessages::builder()
                .session_id(session)
                .after_message_id(after)
                .maybe_before_message_id(before)
                .limit(limit)
                .maybe_query(query)
                .message_types(types)
                .build()
                .fetch(&pool)
                .await
                .unwrap()
                .into_iter()
                .map(|row| row.id)
                .collect::<Vec<_>>()
        };
        let search = needle.as_deref();

        assert_eq!(read(1, 0, None, 50, search, &[]).await, [10, 13, 15]);
        assert_eq!(read(1, 0, None, 2, search, &[]).await, [10, 13]);
        assert_eq!(read(1, 10, Some(15), 50, search, &[]).await, [13]);
        let text = ["text".to_string()];
        assert_eq!(read(1, 0, None, 50, search, &text).await, [13]);
        assert!(read(3, 0, None, 50, search, &[]).await.is_empty());
        assert_eq!(read(1, 10, None, 2, None, &[]).await, [12, 13]);
    }

    #[tokio::test]
    async fn a_session_search_walks_the_text_index() {
        let searches = [None, Some(9)].map(|before| {
            SessionMessages::builder()
                .session_id(1)
                .after_message_id(0)
                .maybe_before_message_id(before)
                .limit(50)
                .query("needle")
                .build()
                .select()
        });
        assert_walk_the_text_index(&searches).await;
    }
}
