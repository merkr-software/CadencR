//! How the transcript rows of the `!` commands Cadencr ran itself are found.
//!
//! They are `Bash` tool calls like the agent's own, tens of thousands of which
//! a long conversation holds. Their payload tells them apart, but reading it
//! means parsing the JSON of every `Bash` call; their tool use id does too, and
//! `idx_agent_messages_session_tool_use` finds it at once.

/// Starts the `tool_use_id` of every managed shell row, and of no other row.
/// Written since the first managed shell, so no stored row lacks it.
pub const TOOL_USE_ID_PREFIX: &str = "cadencr-user-shell-";

/// SQL condition true for the managed shell rows of `agent_messages`, to add
/// to a `session_id = …` that lets the index apply (a macro so queries stay
/// compile-time literals, as sqlx requires). The argument is the table's alias
/// with its dot, or `""`.
///
/// `.` follows `-` in byte order: the range holds exactly the ids that start
/// with the prefix. No condition on `message_type` or `tool_name`: the planner
/// would then prefer the index on those and read every `Bash` call again.
macro_rules! managed_shell_row {
    ($alias:literal) => {
        concat!(
            $alias,
            "tool_use_id >= 'cadencr-user-shell-' AND ",
            $alias,
            "tool_use_id < 'cadencr-user-shell.' AND json_valid(",
            $alias,
            "content) AND json_extract(",
            $alias,
            "content, '$.__cadencr_user_shell.strategy') = 'cadencr_managed'"
        )
    };
}
pub(crate) use managed_shell_row;

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_condition_selects_every_managed_row_and_nothing_else() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE rows (id INTEGER PRIMARY KEY, tool_use_id TEXT, content TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        let managed = r#"{"__cadencr_user_shell":{"strategy":"cadencr_managed"}}"#;
        for (id, tool_use_id, content) in [
            (1, Some(format!("{TOOL_USE_ID_PREFIX}0b5c")), managed),
            (2, Some(format!("{TOOL_USE_ID_PREFIX}zzzz")), managed),
            (3, Some("toolu_01".to_string()), managed),
            (4, Some("cadencr-user-shell.x".to_string()), managed),
            (5, Some(format!("{TOOL_USE_ID_PREFIX}bad")), "not json"),
            (
                6,
                Some(format!("{TOOL_USE_ID_PREFIX}own")),
                r#"{"command":"ls"}"#,
            ),
            (7, None, managed),
        ] {
            sqlx::query("INSERT INTO rows VALUES (?, ?, ?)")
                .bind(id)
                .bind(tool_use_id)
                .bind(content)
                .execute(&pool)
                .await
                .unwrap();
        }
        let matched: Vec<i64> = sqlx::query_scalar(concat!(
            "SELECT m.id FROM rows m WHERE ",
            managed_shell_row!("m."),
            " ORDER BY m.id"
        ))
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(matched, [1, 2]);
    }
}
