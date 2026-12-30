use super::test_fixtures::database_before;

const VERSION: i64 = 20261230230000;

/// A sub-agent of `saved` tool calls, plus its handed-back report when `handed`.
fn sub_agent(id: &str, count: Option<i64>, saved: usize, handed: bool) -> String {
    let count = count.map_or("NULL".to_string(), |count| count.to_string());
    let mut sql = format!(
        "INSERT INTO agent_subagent_runs
            (session_id, tool_use_id, status, tool_use_count, started_at, updated_at)
         VALUES (1, '{id}', 'completed', {count}, 't0', 't0');"
    );
    let tools = std::iter::repeat_n("Read", saved).chain(handed.then_some("SubagentHandback"));
    for tool in tools {
        for kind in ["tool_call", "tool_result"] {
            sql.push_str(&format!(
                "INSERT INTO agent_messages
                    (session_id, role, content, message_type, tool_name, parent_tool_use_id)
                 VALUES (1, 'assistant', '{{}}', '{kind}', '{tool}', '{id}');"
            ));
        }
    }
    sql
}

/// Only a count exactly one short of the saved calls, on a run that handed its
/// report back, is known to be wrong. Every other one stays as it was.
#[tokio::test]
async fn only_counts_one_short_of_the_saved_actions_are_corrected() {
    let pool = database_before(VERSION).await;
    let runs = [
        ("one_short", Some(2), 3, true, Some(3)),
        ("only_action_hidden", Some(0), 1, true, Some(1)),
        ("right", Some(3), 3, true, Some(3)),
        ("no_report", Some(2), 3, false, Some(2)),
        ("two_short", Some(1), 3, true, Some(1)),
        ("trimmed", Some(4), 0, true, Some(4)),
        ("never_counted", None, 1, true, None),
    ];
    let mut seed = "PRAGMA foreign_keys = ON;
        INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
        INSERT INTO features (id, project_id, title) VALUES (1, 1, 'f');
        INSERT INTO agent_sessions (id, feature_id, agent_type, status)
            VALUES (1, 1, 'session', 'paused');"
        .to_string();
    for (id, count, saved, handed, _) in runs {
        seed.push_str(&sub_agent(id, count, saved, handed));
    }
    sqlx::raw_sql(sqlx::AssertSqlSafe(seed))
        .execute(&pool)
        .await
        .unwrap();

    super::MIGRATOR.run(&pool).await.unwrap();

    let counts: Vec<(String, Option<i64>)> =
        sqlx::query_as("SELECT tool_use_id, tool_use_count FROM agent_subagent_runs ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        counts,
        runs.map(|(id, _, _, _, expected)| (id.to_string(), expected))
    );
    let violations = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert!(violations.is_empty());
}
