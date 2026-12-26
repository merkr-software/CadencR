use serde_json::{json, Value};

use super::{source_request, McpContext};
use crate::domain::mcp::control::WORKTREE_STATUS_ENDPOINT;

/// What each of `session_ids` changed, from the service: it resolves the
/// conversations' checkouts and runs Git.
pub(crate) async fn worktree_changes(
    session_ids: &[i64],
    ctx: &McpContext,
) -> Result<Vec<Value>, String> {
    if session_ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut request = source_request(ctx, "project_get_worktree_status")?;
    request["session_ids"] = json!(session_ids);
    let mut answer = ctx
        .control()?
        .post_json_idempotent(WORKTREE_STATUS_ENDPOINT, request)
        .await?;
    match answer.get_mut("sessions").map(Value::take) {
        Some(Value::Array(sessions)) => Ok(sessions),
        _ => Err("The CadencR service gave no worktree status".into()),
    }
}
