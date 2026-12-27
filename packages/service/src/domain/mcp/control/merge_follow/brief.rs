//! The first message of a merge-followed worker: the lead's few words naming
//! the worker's item, then the worker rules and the lead's whole task, added
//! by CadencR. The lead writes neither, so spawning N workers costs it N short
//! tool calls instead of N copies of the task, and no rule of the task is lost
//! in a paraphrase.

use crate::domain::agents::orchestration_skills::skill_arguments;
use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;

/// The lead's task is context for the worker, not its item: a pasted spec
/// longer than this is cut so N workers do not each pay for all of it.
const TASK_CHARS: usize = 16_000;

pub(in crate::domain::mcp::control) async fn worker_brief(
    state: &McpControlContext,
    lead_session_id: i64,
    item: &str,
    base_branch: &str,
) -> Result<String, AppError> {
    let task = latest_human_request(&state.read_pool, lead_session_id).await?;
    Ok(compose(item, base_branch, lead_session_id, task.as_deref()))
}

/// How a worker makes its branch mergeable into `base`, after committing:
/// shared by the brief and by a fix request after a refused merge.
pub(super) fn merge_steps(base: &str) -> String {
    format!(
        "Then run `git merge {base}` to take in the items already merged; if it merged \
         anything, resolve every conflict keeping both sides' intent, rerun the tests and \
         commit. End with one line: the commit hash and the test result."
    )
}

fn compose(item: &str, base_branch: &str, lead_session_id: i64, task: Option<&str>) -> String {
    let rules = format!(
        "## Worker rules (added by CadencR)\n\n\
         You are one worker of a parallel build: do only the item above, in your current \
         directory, while other workers do the other items in their own worktrees. Do not spawn \
         agents, switch branches, push or merge your branch anywhere yourself, and leave the \
         task's closing steps (merging every item, reports, the final full run) to the lead. In \
         shared files change only what your item needs, without reformatting or moving other \
         code. When the task leaves your item unclear, read the lead's conversation (CadencR \
         session {lead_session_id}) with `project_read_session` instead of guessing.\n\n\
         When your item works: run its tests and commit all your work \
         (`git add -A && git commit -m \"<item>\"`). {} CadencR then merges your branch into \
         `{base_branch}`.",
        merge_steps(base_branch)
    );
    let item = item.trim();
    match task {
        Some(task) => format!(
            "{item}\n\n{rules}\n\n## The lead's whole task, for context only\n\n{}",
            capped(task)
        ),
        None => format!("{item}\n\n{rules}"),
    }
}

fn capped(task: &str) -> String {
    match task.char_indices().nth(TASK_CHARS) {
        Some((end, _)) => format!("{}\n…(truncated)", &task[..end]),
        None => task.to_string(),
    }
}

/// The lead's last top-level message typed by a person, without a leading
/// `/cadencr:<skill>` invocation and without attachment payloads.
async fn latest_human_request(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<Option<String>, AppError> {
    let content: Option<String> = sqlx::query_scalar(
        "SELECT m.content FROM agent_messages m
         LEFT JOIN agent_message_origins o ON o.message_id = m.id
         WHERE m.session_id = ? AND m.role = 'user' AND m.message_type = 'user_message'
           AND m.parent_tool_use_id IS NULL
           AND (o.origin_kind IS NULL OR o.origin_kind IN ('human', 'imported'))
         ORDER BY m.id DESC LIMIT 1",
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await?;
    Ok(content.and_then(|content| request_text(&content)))
}

fn request_text(content: &str) -> Option<String> {
    let text = match serde_json::from_str::<serde_json::Value>(content) {
        // Attachments are persisted as content blocks: keep the text blocks.
        Ok(serde_json::Value::Array(blocks)) => blocks
            .iter()
            .filter(|block| block["type"] == "text")
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => content.to_string(),
    };
    let text = skill_arguments(text.trim()).trim();
    (!text.is_empty()).then(|| text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brief_puts_the_item_first_then_the_rules_and_the_task() {
        let brief = compose(" W1. Rate limiting. ", "main", 77, Some("Ship W1 and W2."));
        assert!(brief.starts_with("W1. Rate limiting.\n\n## Worker rules"));
        assert!(brief.contains("`git merge main`"));
        assert!(brief.contains("(CadencR session 77) with `project_read_session`"));
        assert!(brief.ends_with("for context only\n\nShip W1 and W2."));
        assert!(!compose("W1", "main", 77, None).contains("whole task"));
        let long = "x".repeat(TASK_CHARS + 1);
        assert!(compose("W1", "main", 77, Some(&long)).ends_with("x\n…(truncated)"));
    }

    #[test]
    fn request_text_drops_the_skill_command_and_attachments() {
        assert_eq!(
            request_text("/cadencr:orchestrate\nShip it.").as_deref(),
            Some("Ship it.")
        );
        assert_eq!(request_text("Ship it.").as_deref(), Some("Ship it."));
        assert_eq!(
            request_text("/cadencr:orchestrate --model=haiku --mode=x\nShip --it=1.").as_deref(),
            Some("Ship --it=1.")
        );
        let blocks = r#"[{"type":"text","text":"Ship it."},{"type":"image","source":"AAAA"}]"#;
        assert_eq!(request_text(blocks).as_deref(), Some("Ship it."));
        assert_eq!(request_text("/cadencr:orchestrate"), None);
    }

    #[tokio::test]
    async fn latest_human_request_skips_generated_messages() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title) VALUES (1, 1, 'lead');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (1, 1, 'session', 'running');
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
             VALUES (1, 1, 'user', '/cadencr:orchestrate Build it.', 'user_message'),
                    (2, 1, 'user', '<cadencr-reply>done</cadencr-reply>', 'user_message');
             INSERT INTO agent_message_origins (message_id, origin_kind, source_session_id)
             VALUES (2, 'session_generated', 1);",
        )
        .execute(&pool)
        .await
        .unwrap();
        let task = latest_human_request(&pool, 1).await.unwrap();
        assert_eq!(task.as_deref(), Some("Build it."));
    }
}
