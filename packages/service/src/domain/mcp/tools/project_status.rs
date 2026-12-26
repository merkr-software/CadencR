use serde_json::json;

use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::tools::helpers::{lifecycle, require_i64, turn_state};

use super::project::ensure_current_project_session;
use super::project_list::current_project;

pub(super) async fn get_session_status(
    ctx: &McpContext,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let project = current_project(ctx).await?;
    let session_id = require_i64(args, "session_id")?;
    ensure_current_project_session(ctx, session_id, project.id).await?;

    let (status, pending_permission, pending_questions): (String, Option<String>, Option<String>) =
        sqlx::query_as(
            "SELECT status, pending_permission, pending_questions
         FROM agent_sessions WHERE id = ?",
        )
        .bind(session_id)
        .fetch_one(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read session status: {e}"))?;
    let turn_state = turn_state(
        &status,
        pending_permission.is_some(),
        pending_questions.is_some(),
    );
    let lifecycle = lifecycle(&status);
    let pending_queue_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_session_prompt_queue
         WHERE session_id = ? AND status = 'pending' AND origin_kind = 'session'",
    )
    .bind(session_id)
    .fetch_one(&ctx.read_pool)
    .await
    .map_err(|e| format!("Failed to read pending queue count: {e}"))?;

    Ok(json!({
        "session_id": session_id,
        "project_id": project.id,
        "source_session_id": ctx.source_session_id,
        "status": status,
        "lifecycle": lifecycle,
        "turn_state": turn_state,
        "pending_queue_count": pending_queue_count,
        "has_pending_queue": pending_queue_count > 0,
        "delivery_mode": "reactive_push",
        "polling_guidance": "Recovery snapshot only. Followed gates and awaited replies are delivered automatically; do not poll status or session tails."
    }))
}
