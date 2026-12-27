//! Refresh pending ACP permission prompts when the gated tool input arrives
//! after `session/request_permission`.

use serde_json::Value;

use cadencr_agent_api::adapter::{RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata};
use cadencr_agent_api::mcp_wrapper::{is_canonical_mcp_tool_name, is_mcp_placeholder_tool_name};

use super::events_tool_call_metadata::is_empty_value;
use super::permission_events::permission_raw_event;
use super::permissions_dispatch::{read_pending, write_pending, PendingPermissions};
use cadencr_agent_api::adapter::extract_permission_preview;

pub async fn has_pending_permission_for_tool_call(
    pending: &PendingPermissions,
    tool_call_id: &str,
) -> bool {
    read_pending(pending)
        .values()
        .any(|entry| entry.request.tool_use_id.as_deref() == Some(tool_call_id))
}

#[bon::builder]
pub async fn refreshed_permission_event_for_tool_input(
    pending: &PendingPermissions,
    session_id: Option<String>,
    tool_call_id: &str,
    tool_name: Option<String>,
    tool_input: Option<Value>,
) -> Option<RuntimeEvent> {
    let (request, params) = {
        let mut pending = write_pending(pending);
        let entry = pending
            .values_mut()
            .find(|entry| entry.request.tool_use_id.as_deref() == Some(tool_call_id))?;
        let upgraded_name = tool_name.filter(|name| {
            is_mcp_placeholder_tool_name(&entry.request.tool_name)
                && is_canonical_mcp_tool_name(name)
        });
        let next_input = tool_input.filter(|v| !is_empty_value(v));
        let input_changed = next_input
            .as_ref()
            .is_some_and(|next| &entry.request.tool_input != next);
        if !input_changed && upgraded_name.is_none() {
            return None;
        }
        if let Some(name) = upgraded_name {
            entry.request.tool_name = name;
        }
        if let Some(input) = next_input {
            entry.request.tool_input = input;
            entry.request.preview = extract_permission_preview(&entry.request.tool_input);
        }
        (entry.request.clone(), entry.params.clone())
    };
    Some(RuntimeEvent::new(
        RuntimeEventMetadata {
            session_id,
            usage: None,
            context_window: None,
            raw: permission_raw_event(&request, &params),
        },
        RuntimeEventKind::Other,
    ))
}
