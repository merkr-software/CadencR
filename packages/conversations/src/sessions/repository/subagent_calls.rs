//! Marks the tool rows of a page the sub-agent registry has a run for.
//!
//! The registry, not the tool's name, says which calls launched a sub-agent: a
//! skill runs in one only when it asks for a forked context, and its call
//! keeps the skill tool's name either way.

use std::collections::{HashMap, HashSet};

use sqlx::SqlitePool;

use super::super::models::AgentMessageRow;
use crate::error::AppError;

pub(super) async fn mark_subagent_calls(
    pool: &SqlitePool,
    messages_by_session: &mut HashMap<i64, Vec<AgentMessageRow>>,
) -> Result<(), AppError> {
    for (session_id, messages) in messages_by_session {
        if messages.iter().all(|message| message.tool_use_id.is_none()) {
            continue;
        }
        let carriers: HashSet<String> =
            sqlx::query_scalar("SELECT tool_use_id FROM agent_subagent_runs WHERE session_id = ?")
                .bind(session_id)
                .fetch_all(pool)
                .await?
                .into_iter()
                .collect();
        if carriers.is_empty() {
            continue;
        }
        for message in messages {
            message.subagent = message
                .tool_use_id
                .as_ref()
                .is_some_and(|id| carriers.contains(id));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::feature_state::get_feature_agent_state;
    use super::super::test_support::*;

    #[tokio::test]
    async fn a_registered_skill_call_nests_its_actions_and_report() {
        let pool = setup_test_db().await;
        let feature_id = insert_feature(&pool).await;
        let session_id = insert_session(&pool, feature_id, "idle").await;
        let skill = Some("Skill");
        for (kind, content, tool, id, parent) in [
            ("tool_call", r#"{"skill":"audit"}"#, skill, "forked", None),
            ("tool_call", "{}", Some("Read"), "r1", Some("forked")),
            ("tool_result", "Two issues", None, "forked", None),
            ("tool_call", r#"{"skill":"deploy"}"#, skill, "inline", None),
            ("tool_result", "Launching skill", None, "inline", None),
        ] {
            insert_message(&pool, session_id, kind, content, tool, Some(id), parent).await;
        }
        insert_subagent_run(&pool, session_id, "forked").await;

        let state = get_feature_agent_state(&pool, feature_id, None, None, None, None)
            .await
            .unwrap();
        let blocks = &state.sessions[0].blocks;
        assert_eq!(blocks.len(), 3, "the fork's rows are all under its call");
        let children = blocks[0].child_blocks.as_ref().expect("nested rows");
        assert_eq!(blocks[0].subagent, Some(true));
        assert_eq!(children[0].tool_name.as_deref(), Some("Read"));
        assert_eq!(children[0].subagent, None);
        assert_eq!(children[1].content, "Two issues");
        assert_eq!(children[1].subagent, Some(true));

        assert_eq!(blocks[1].subagent, None);
        assert!(blocks[1].child_blocks.is_none());
        assert_eq!(blocks[2].type_, "tool_result");
    }

    #[tokio::test]
    async fn a_registered_call_takes_children_before_it_has_any() {
        let pool = setup_test_db().await;
        let feature_id = insert_feature(&pool).await;
        let session_id = insert_session(&pool, feature_id, "running").await;
        insert_message(
            &pool,
            session_id,
            "tool_call",
            "{}",
            Some("Skill"),
            Some("forked"),
            None,
        )
        .await;
        insert_subagent_run(&pool, session_id, "forked").await;

        let state = get_feature_agent_state(&pool, feature_id, None, None, None, None)
            .await
            .unwrap();
        let call = &state.sessions[0].blocks[0];
        assert!(call.child_blocks.as_ref().is_some_and(Vec::is_empty));
    }
}
