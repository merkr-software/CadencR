//! How the MCP tools search messages by text.
//!
//! The text index is walked in the order of the results, so a search stops at
//! its LIMIT instead of reading every match: a common word has hundreds of
//! thousands.

use sqlx::{QueryBuilder, Sqlite, SqlitePool};

use super::workspace_args::{push_i64_filter, push_string_filter};

/// `m`, the messages matching `agent_messages_fts MATCH`. `CROSS JOIN` keeps
/// the index first: started from the messages, SQLite runs the search again for
/// each one. The inner joins that follow have to be `CROSS JOIN` too.
pub(super) const MATCHED_MESSAGES: &str =
    "agent_messages_fts CROSS JOIN agent_messages m ON m.id = agent_messages_fts.rowid";

/// `m.id`, as the index knows it. Ordering by `m.id` itself reads and sorts
/// every match before it returns one.
pub(super) const MATCHED_ID: &str = "agent_messages_fts.rowid";

/// Messages listed before a search, at most: some 20 ms. In a larger scope the
/// walk reads the row of each match it meets, until enough are in scope.
const LISTED_MESSAGES: i64 = 100_000;

/// The sessions a search is limited to. An empty list sets no limit.
#[derive(bon::Builder)]
pub(super) struct SearchScope {
    #[builder(default)]
    project_ids: Vec<i64>,
    #[builder(default)]
    providers: Vec<String>,
    #[builder(default)]
    models: Vec<String>,
    #[builder(default)]
    statuses: Vec<String>,
}

impl SearchScope {
    /// Limits a query on `features f` and `agent_sessions s` to the scope.
    pub(super) fn push_filter(&self, builder: &mut QueryBuilder<Sqlite>) {
        self.push_sessions(builder, "f", "s");
    }

    /// Speeds up a text search limited to a small scope, without changing what
    /// it finds. The scope may hold none of a common word's matches, and the
    /// walk would read the row of each one to find out: listing the messages in
    /// scope first, from indexes, leaves only their rows to read.
    pub(super) async fn push_messages_if_few(
        &self,
        builder: &mut QueryBuilder<Sqlite>,
        pool: &SqlitePool,
    ) -> Result<(), sqlx::Error> {
        if !self.is_everything() && self.holds_at_most(pool, LISTED_MESSAGES).await? {
            self.push_messages(builder);
        }
        Ok(())
    }

    fn push_messages(&self, builder: &mut QueryBuilder<Sqlite>) {
        // `+` keeps FTS5 from looking up every one of these ids instead.
        builder.push(" AND +agent_messages_fts.rowid IN (");
        self.push_message_ids(builder);
        builder.push(")");
    }

    fn is_everything(&self) -> bool {
        self.project_ids.is_empty()
            && self.providers.is_empty()
            && self.models.is_empty()
            && self.statuses.is_empty()
    }

    async fn holds_at_most(&self, pool: &SqlitePool, count: i64) -> Result<bool, sqlx::Error> {
        let mut builder = QueryBuilder::new("SELECT COUNT(*) FROM (");
        self.push_message_ids(&mut builder);
        builder.push(" LIMIT ").push_bind(count + 1).push(")");
        let held: i64 = builder.build_query_scalar().fetch_one(pool).await?;
        Ok(held <= count)
    }

    fn push_message_ids(&self, builder: &mut QueryBuilder<Sqlite>) {
        builder.push(
            "SELECT scoped.id FROM features scope
             CROSS JOIN agent_sessions owner ON owner.feature_id = scope.id
             CROSS JOIN agent_messages scoped ON scoped.session_id = owner.id
             WHERE 1 = 1",
        );
        self.push_sessions(builder, "scope", "owner");
    }

    fn push_sessions(&self, builder: &mut QueryBuilder<Sqlite>, feature: &str, session: &str) {
        push_i64_filter(builder, &format!("{feature}.project_id"), &self.project_ids);
        for (column, values) in [
            ("runtime_provider", &self.providers),
            ("model", &self.models),
            ("status", &self.statuses),
        ] {
            push_string_filter(builder, &format!("{session}.{column}"), values);
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::shared::test_query_plan::{
        assert_no_full_scan, pools_without_and_with_message_stats, query_plan,
    };

    /// A search has to walk the index in the order of its results and stop at
    /// its LIMIT, and to find every other row by key.
    pub(in crate::domain::mcp::tools) async fn assert_walk_the_text_index(
        searches: &[QueryBuilder<Sqlite>],
    ) {
        for pool in pools_without_and_with_message_stats().await {
            for search in searches {
                let sql = search.sql();
                let plan = query_plan(&pool, sql.as_str()).await;
                assert!(
                    plan.starts_with("SCAN agent_messages_fts VIRTUAL TABLE"),
                    "{}\n{plan}",
                    sql.as_str()
                );
                assert!(!plan.contains("ORDER BY"), "sorts the matches:\n{plan}");
                assert_no_full_scan(&plan, &["agent_messages_fts"]);
            }
        }
    }

    /// Without the list of its messages, as for a scope that holds too many.
    fn search_in_large_scope(scope: &SearchScope) -> QueryBuilder<Sqlite> {
        let mut builder = QueryBuilder::new("SELECT m.id FROM ");
        builder.push(MATCHED_MESSAGES).push(
            " CROSS JOIN agent_sessions s ON s.id = m.session_id
              CROSS JOIN features f ON f.id = s.feature_id
              WHERE agent_messages_fts MATCH ?",
        );
        scope.push_filter(&mut builder);
        builder.push(format!(" ORDER BY {MATCHED_ID} DESC LIMIT 10"));
        builder
    }

    #[tokio::test]
    async fn a_search_in_a_large_scope_walks_the_text_index() {
        let codex = vec!["codex".to_string()];
        let searches = [
            SearchScope::builder().project_ids(vec![1, 2]).build(),
            SearchScope::builder()
                .providers(codex.clone())
                .models(codex.clone())
                .statuses(codex)
                .build(),
        ]
        .map(|scope| search_in_large_scope(&scope));
        assert_walk_the_text_index(&searches).await;
    }

    #[tokio::test]
    async fn a_scope_is_listed_only_when_it_is_limited_and_small() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (901, 'a', '/a');
             INSERT INTO features (id, project_id, title) VALUES (911, 901, 'f');
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 911, 'session');
             INSERT INTO agent_messages (session_id, role, message_type, content) VALUES
                 (1, 'user', 'user_message', 'a'), (1, 'assistant', 'text', 'b');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let project = SearchScope::builder().project_ids(vec![901]).build();
        assert!(project.holds_at_most(&pool, 2).await.unwrap());
        assert!(!project.holds_at_most(&pool, 1).await.unwrap());

        for (scope, listed) in [(SearchScope::builder().build(), false), (project, true)] {
            let mut builder = QueryBuilder::new("");
            scope
                .push_messages_if_few(&mut builder, &pool)
                .await
                .unwrap();
            assert_eq!(!builder.sql().as_str().is_empty(), listed);
        }
    }
}
