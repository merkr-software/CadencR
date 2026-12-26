use serde_json::{json, Value};

use super::{relay_fields, require_i64, source_request, McpContext};
use crate::domain::mcp::control::{UNARCHIVE_SESSION_ENDPOINT, UPDATE_SESSION_ENDPOINT};

/// Relay `workspace_update_session` to the service, which owns the manual
/// title's marker and the broadcasts that refresh open windows.
pub(crate) async fn update_session(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = source_request(ctx, "workspace_update_session")?;
    request["session_id"] = json!(require_i64(args, "session_id")?);
    // An absent label is kept and a null one cleared: relayed as it came.
    relay_fields(args, &mut request, &["title", "label"]);
    ctx.control()?
        .post_json(UPDATE_SESSION_ENDPOINT, request)
        .await
}

/// Relay `workspace_unarchive_session`: the service stops an archive cleanup
/// still running before the conversation comes back.
pub(crate) async fn unarchive_session(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = source_request(ctx, "workspace_unarchive_session")?;
    request["session_id"] = json!(require_i64(args, "session_id")?);
    ctx.control()?
        .post_json(UNARCHIVE_SESSION_ENDPOINT, request)
        .await
}
