use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool};

use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::tools::message_search::{SearchScope, MATCHED_ID, MATCHED_MESSAGES};
use crate::domain::mcp::tools::messages::{fts_literal_query, TOOL_RESULTS_NOT_INDEXED};

const DEFAULT_LIMIT: i64 = 10;
const MAX_LIMIT: i64 = 50;
const DEFAULT_SNIPPET_CHARS: i64 = 400;
const MAX_SNIPPET_CHARS: i64 = 2_000;

#[derive(FromRow)]
struct SearchRow {
    message_id: i64,
    role: String,
    message_type: String,
    snippet: String,
    created_at: String,
    feature_id: i64,
    feature_title: String,
    session_id: i64,
    status: String,
    runtime_provider: Option<String>,
    model: Option<String>,
}

pub async fn find_related_sessions(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let query = args
        .get("query")
        .and_then(serde_json::Value::as_str)
        .and_then(fts_literal_query)
        .ok_or_else(|| "query is required".to_string())?;
    let project_id = current_project_id(ctx).await?;
    let rows = search_project(
        &ctx.read_pool,
        project_id,
        &query,
        limit(args),
        snippet_chars(args),
    )
    .await
    .map_err(|e| format!("Failed to find related project sessions: {e}"))?;
    Ok(json!({
        "project_id": project_id,
        "results": rows.into_iter().map(search_json).collect::<Vec<_>>(),
        "search_scope": TOOL_RESULTS_NOT_INDEXED,
    }))
}

async fn current_project_id(ctx: &McpContext) -> Result<i64, String> {
    sqlx::query_scalar("SELECT project_id FROM features WHERE id = ?")
        .bind(ctx.feature_id)
        .fetch_optional(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to resolve current project: {e}"))?
        .ok_or_else(|| format!("Feature {} does not belong to a project", ctx.feature_id))
}

async fn search_project(
    pool: &SqlitePool,
    project_id: i64,
    query: &str,
    limit: i64,
    snippet_chars: i64,
) -> Result<Vec<SearchRow>, sqlx::Error> {
    search_query(pool, project_id, query, limit, snippet_chars)
        .await?
        .build_query_as()
        .fetch_all(pool)
        .await
}

async fn search_query(
    pool: &SqlitePool,
    project_id: i64,
    query: &str,
    limit: i64,
    snippet_chars: i64,
) -> Result<QueryBuilder<Sqlite>, sqlx::Error> {
    let mut builder = QueryBuilder::new(
        "SELECT m.id AS message_id, m.role, m.message_type, substr(m.content, 1, ",
    );
    builder
        .push_bind(snippet_chars)
        .push(
            ") AS snippet, m.created_at, f.id AS feature_id, f.title AS feature_title,
             s.id AS session_id, s.status, s.runtime_provider, s.model
             FROM ",
        )
        .push(MATCHED_MESSAGES)
        .push(
            " CROSS JOIN agent_sessions s ON s.id = m.session_id
              CROSS JOIN features f ON f.id = s.feature_id
              WHERE agent_messages_fts MATCH ",
        )
        .push_bind(query.to_owned());
    let scope = SearchScope::builder().project_ids(vec![project_id]).build();
    scope.push_filter(&mut builder);
    scope.push_messages_if_few(&mut builder, pool).await?;
    builder
        .push(" ORDER BY ")
        .push(MATCHED_ID)
        .push(" DESC LIMIT ")
        .push_bind(limit);
    Ok(builder)
}

fn search_json(row: SearchRow) -> serde_json::Value {
    json!({
        "message": {
            "id": row.message_id,
            "role": row.role,
            "message_type": row.message_type,
            "created_at": row.created_at
        },
        "snippet": row.snippet,
        "feature": { "id": row.feature_id, "title": row.feature_title },
        "session": {
            "id": row.session_id,
            "status": row.status,
            "provider": row.runtime_provider,
            "model": row.model
        }
    })
}

fn limit(args: &serde_json::Value) -> i64 {
    args.get("limit")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT)
}

fn snippet_chars(args: &serde_json::Value) -> i64 {
    args.get("snippet_chars")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(DEFAULT_SNIPPET_CHARS)
        .clamp(1, MAX_SNIPPET_CHARS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mcp::tools::message_search::tests::assert_walk_the_text_index;
    use crate::shared::test_db::migrated_pool;

    /// Two projects, and one message of every indexed type in each session.
    async fn pool_with_two_projects() -> SqlitePool {
        let pool = migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (901, 'a', '/a'), (902, 'b', '/b');
             INSERT INTO features (id, project_id, title)
                 VALUES (911, 901, 'first'), (912, 901, 'second'), (921, 902, 'elsewhere');
             INSERT INTO agent_sessions (id, feature_id, agent_type)
                 VALUES (9110, 911, 'session'), (9120, 912, 'session'), (9210, 921, 'session');
             INSERT INTO agent_messages (id, session_id, role, message_type, content) VALUES
                 (90001, 9110, 'user', 'user_message', 'needle asked'),
                 (90002, 9210, 'user', 'user_message', 'needle elsewhere'),
                 (90003, 9120, 'assistant', 'tool_call', 'needle called'),
                 (90004, 9120, 'user', 'tool_result', 'needle not indexed'),
                 (90005, 9110, 'assistant', 'thinking', 'needle thought'),
                 (90006, 9110, 'assistant', 'text', 'nothing here'),
                 (90007, 9210, 'assistant', 'text', 'needle elsewhere again');",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    async fn found(pool: &SqlitePool, project: i64, query: &str, limit: i64) -> Vec<i64> {
        search_project(pool, project, &fts_literal_query(query).unwrap(), limit, 80)
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.message_id)
            .collect()
    }

    #[tokio::test]
    async fn the_newest_matches_of_the_project_come_first_whatever_their_type() {
        let pool = pool_with_two_projects().await;
        assert_eq!(found(&pool, 901, "needle", 10).await, [90005, 90003, 90001]);
        assert_eq!(found(&pool, 901, "needle", 2).await, [90005, 90003]);
        assert_eq!(found(&pool, 902, "needle", 10).await, [90007, 90002]);
        assert!(found(&pool, 901, "elsewhere", 10).await.is_empty());
        assert!(found(&pool, 999, "needle", 10).await.is_empty());
    }

    #[tokio::test]
    async fn a_project_search_walks_the_text_index() {
        let pool = migrated_pool().await;
        let search = search_query(&pool, 901, "needle", 10, 80).await.unwrap();
        assert_walk_the_text_index(&[search]).await;
    }
}
