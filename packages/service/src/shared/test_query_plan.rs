//! `EXPLAIN QUERY PLAN` assertions for queries that depend on an index.
//!
//! A missing index does not always show up as `SCAN <table>`: SQLite prints a
//! correlated subquery that walks a whole table as a bare `SEARCH <alias>`
//! (no `USING ...`), and an `AUTOMATIC` index is built by scanning the table
//! on every run. All of these are full scans, so all fail here.

use sqlx::SqlitePool;

pub(crate) use super::test_db::fresh_pool as migrated_pool;

/// Forge `ANALYZE` statistics (`(index, stat)` pairs for `table`) so the
/// planner sees the cost model another SQLite version or a real `ANALYZE` may
/// produce. A query that must keep its index has to survive this.
pub(crate) async fn forge_index_stats(pool: &SqlitePool, table: &str, stats: &[(&str, &str)]) {
    sqlx::query("ANALYZE sqlite_schema")
        .execute(pool)
        .await
        .unwrap();
    for (index, stat) in stats {
        sqlx::query("INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)")
            .bind(table)
            .bind(index)
            .bind(stat)
            .execute(pool)
            .await
            .unwrap();
    }
    // Reloads the statistics into the planner.
    sqlx::query("ANALYZE sqlite_schema")
        .execute(pool)
        .await
        .unwrap();
}

/// What `ANALYZE` says of `agent_messages` on a 7 GB database (1.8 million
/// messages in 2,000 sessions).
const LARGE_MESSAGE_STATS: &[(&str, &str)] = &[
    ("idx_agent_messages_session_id_desc", "1834525 931 1"),
    (
        "idx_agent_messages_session_role_created",
        "1834525 931 466 2",
    ),
    ("idx_agent_messages_provider_uuid", "1834525 931 2"),
    ("idx_agent_messages_session_tool_use", "1430000 730 2"),
    ("idx_agent_messages_session_created", "1834525 931 2"),
    ("idx_agent_messages_session_type_tool", "1834525 931 152 60"),
];

/// A database without statistics, then one with those of a large database: the
/// service never runs `ANALYZE`, but a query on messages has to keep its plan
/// if anything does.
pub(crate) async fn pools_without_and_with_message_stats() -> [SqlitePool; 2] {
    let [without, with] = [migrated_pool().await, migrated_pool().await];
    forge_index_stats(&with, "agent_messages", LARGE_MESSAGE_STATS).await;
    [without, with]
}

/// The `detail` column of `EXPLAIN QUERY PLAN` rows, one line per step.
pub(crate) fn plan_details(rows: &[(i64, i64, i64, String)]) -> String {
    rows.iter()
        .map(|(_, _, _, detail)| detail.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The plan of `sql`, with its binds left `NULL`.
pub(crate) async fn query_plan(pool: &SqlitePool, sql: &str) -> String {
    let rows: Vec<(i64, i64, i64, String)> =
        sqlx::query_as(sqlx::AssertSqlSafe(format!("EXPLAIN QUERY PLAN {sql}")))
            .fetch_all(pool)
            .await
            .unwrap();
    plan_details(&rows)
}

/// Fail on any full table scan. `allowed_scans` names the CTEs and `VALUES`
/// lists the query walks on purpose.
pub(crate) fn assert_no_full_scan(details: &str, allowed_scans: &[&str]) {
    for line in details.lines() {
        let mut words = line.split_whitespace();
        let (Some(step), Some(target)) = (words.next(), words.next()) else {
            continue;
        };
        let rest = words.collect::<Vec<_>>().join(" ");
        // `SCAN 3-ROW VALUES CLAUSE` / `SCAN CONSTANT ROW` read no table.
        if rest.contains("VALUES CLAUSE") || line.contains("CONSTANT ROW") {
            continue;
        }
        match step {
            "SCAN" => assert!(
                allowed_scans.contains(&target),
                "full scan of `{target}`:\n{details}"
            ),
            "SEARCH" => assert!(
                rest.starts_with("USING ") && !rest.contains("AUTOMATIC"),
                "`SEARCH {target}` without a stored index walks the whole table:\n{details}"
            ),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::assert_no_full_scan;

    #[test]
    fn accepts_indexed_searches_and_allowed_scans() {
        assert_no_full_scan(
            "MATERIALIZE activity\nSEARCH f USING INDEX idx (status=?)\nSCAN activity\n\
             SEARCH s USING COVERING INDEX idx_s (feature_id=?)\nUSE TEMP B-TREE FOR ORDER BY",
            &["activity"],
        );
    }

    #[test]
    #[should_panic(expected = "without a stored index")]
    fn rejects_a_bare_correlated_search() {
        assert_no_full_scan("SEARCH f USING INDEX idx (status=?)\nSEARCH s", &[]);
    }

    #[test]
    #[should_panic(expected = "without a stored index")]
    fn rejects_an_automatic_index() {
        assert_no_full_scan(
            "SEARCH s USING AUTOMATIC COVERING INDEX (feature_id=?)",
            &[],
        );
    }

    #[test]
    #[should_panic(expected = "full scan of `agent_sessions`")]
    fn rejects_a_table_scan() {
        assert_no_full_scan("SCAN agent_sessions", &[]);
    }
}
