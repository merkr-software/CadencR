//! The project tools given `node` + a session uuid: the session runs on
//! another machine of the mesh, and the service calls it there
//! (`control::mesh_follow`).

use serde_json::json;

use super::{optional_string, require_source_session, McpContext};

fn required_text(args: &serde_json::Value, key: &str) -> Result<String, String> {
    optional_string(args, key)
        .ok_or_else(|| format!("{key} is required with node: the session's cross-machine id"))
}

/// A session tool given `node`: `project_get_session_status`,
/// `project_list_pending_gates`, `project_respond_gate` or
/// `project_send_session_message`.
pub(crate) async fn run_peer_tool(
    tool: &str,
    args: &serde_json::Value,
    ctx: &McpContext,
) -> Result<serde_json::Value, String> {
    match tool {
        "project_respond_gate" => respond_peer_gate(args, ctx).await,
        "project_send_session_message" => send_peer_session_message(args, ctx).await,
        _ => peer_session_status(tool, args, ctx).await,
    }
}

/// `project_get_session_status` / `project_list_pending_gates` with `node`.
async fn peer_session_status(
    tool: &str,
    args: &serde_json::Value,
    ctx: &McpContext,
) -> Result<serde_json::Value, String> {
    let source_session_id = require_source_session(ctx, tool)?;
    let status = ctx
        .control()?
        .post_json(
            "/internal/mcp/project/peer-session-status",
            json!({
                "source_session_id": source_session_id,
                "node": required_text(args, "node")?,
                "session_uuid": required_text(args, "session_uuid")?,
                "require_linked": tool == "project_list_pending_gates",
            }),
        )
        .await?;
    if tool == "project_list_pending_gates" {
        return Ok(json!({ "gates": status["gates"], "machine_name": status["machine_name"] }));
    }
    Ok(status)
}

/// `project_respond_gate` with `node`.
async fn respond_peer_gate(
    args: &serde_json::Value,
    ctx: &McpContext,
) -> Result<serde_json::Value, String> {
    let source_session_id = require_source_session(ctx, "project_respond_gate")?;
    let decision = args
        .get("decision")
        .cloned()
        .ok_or_else(|| "Missing required parameter: decision".to_string())?;
    ctx.control()?
        .post_json(
            "/internal/mcp/project/respond-peer-gate",
            json!({
                "source_session_id": source_session_id,
                "node": required_text(args, "node")?,
                "session_uuid": required_text(args, "session_uuid")?,
                "request_id": optional_string(args, "request_id")
                    .ok_or_else(|| "Missing required parameter: request_id".to_string())?,
                "decision": decision,
            }),
        )
        .await
}

/// `project_send_session_message` with `node`.
async fn send_peer_session_message(
    args: &serde_json::Value,
    ctx: &McpContext,
) -> Result<serde_json::Value, String> {
    let source_session_id = require_source_session(ctx, "project_send_session_message")?;
    let message = optional_string(args, "message")
        .ok_or_else(|| "Missing required parameter: message".to_string())?;
    ctx.control()?
        .post_json_idempotent(
            "/internal/mcp/project/send-peer-message",
            json!({
                "source_session_id": source_session_id,
                "node": required_text(args, "node")?,
                "target_session_uuid": required_text(args, "target_session_uuid")?,
                "message": message,
                "message_uuid": optional_string(args, "message_uuid")
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
                "delivery": optional_string(args, "delivery"),
                "reply": optional_string(args, "reply"),
            }),
        )
        .await
}
