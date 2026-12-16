use std::sync::{Arc, Mutex};

use tokio::sync::mpsc;

use super::events_stream_blocks::EventIndexer;
use super::events_tool_call_metadata::{is_empty_value, merge_tool_input};
use super::stream_events::{stream_delta_event, stream_start_event};
use crate::domain::agents::adapter::{
    RuntimeContentBlock, RuntimeContentDelta, RuntimeError, RuntimeEvent, RuntimePermissionRequest,
};
use crate::domain::agents::mcp_wrapper::{
    is_canonical_mcp_tool_name, is_mcp_placeholder_tool_name,
};

enum PermissionBlockUpdate {
    UpgradeStart {
        index: u64,
        parent: Option<String>,
        input: serde_json::Value,
    },
    InputDelta {
        index: u64,
        parent: Option<String>,
        merged: serde_json::Value,
    },
}

/// A permission request can carry metadata that was missing from the original
/// ACP `tool_call`. Feed that late input back into the same stream block before
/// the request is answered so the rendered and persisted tool call is repaired.
pub(super) async fn emit_permission_tool_update(
    permission: &RuntimePermissionRequest,
    session_id: Option<&str>,
    indexer: &Arc<Mutex<EventIndexer>>,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) {
    let Some(tool_use_id) = permission.tool_use_id.as_deref() else {
        return;
    };
    let update = {
        let mut indexer = indexer.lock().expect("EventIndexer poisoned");
        let Some(recorded_name) = indexer.tool_name_for(tool_use_id) else {
            return;
        };
        let parent = indexer.parent_tool_for(tool_use_id).map(ToOwned::to_owned);
        if is_mcp_placeholder_tool_name(recorded_name)
            && is_canonical_mcp_tool_name(&permission.tool_name)
        {
            indexer.record_tool_name(tool_use_id, &permission.tool_name);
            let input = if !is_empty_value(&permission.tool_input) {
                indexer.record_tool_input(tool_use_id, permission.tool_input.clone());
                permission.tool_input.clone()
            } else {
                indexer
                    .tool_input_for(tool_use_id)
                    .cloned()
                    .unwrap_or_else(|| permission.tool_input.clone())
            };
            let index = indexer.index_for_tool(tool_use_id);
            PermissionBlockUpdate::UpgradeStart {
                index,
                parent,
                input,
            }
        } else {
            let name_changed = recorded_name != permission.tool_name;
            let (merged, input_changed) = {
                let recorded_input = indexer.tool_input_for(tool_use_id);
                let merged = merge_tool_input(recorded_input, permission.tool_input.clone());
                let input_changed = recorded_input != Some(&merged);
                (merged, input_changed)
            };
            if name_changed {
                indexer.record_tool_name(tool_use_id, &permission.tool_name);
            }
            if !input_changed || is_empty_value(&merged) {
                return;
            }
            indexer.record_tool_input(tool_use_id, merged.clone());
            let index = indexer.index_for_tool(tool_use_id);
            PermissionBlockUpdate::InputDelta {
                index,
                parent,
                merged,
            }
        }
    };
    let event = match update {
        PermissionBlockUpdate::UpgradeStart {
            index,
            parent,
            input,
        } => stream_start_event(
            session_id.unwrap_or(""),
            index,
            RuntimeContentBlock::ToolUse {
                id: tool_use_id.to_string(),
                name: permission.tool_name.clone(),
                input,
            },
            parent.as_deref(),
        ),
        PermissionBlockUpdate::InputDelta {
            index,
            parent,
            merged,
        } => {
            let partial_json = serde_json::to_string(&merged)
                .expect("serializing a serde_json::Value cannot fail");
            stream_delta_event(
                session_id.unwrap_or(""),
                index,
                RuntimeContentDelta::InputJson { partial_json },
                parent.as_deref(),
            )
        }
    };
    if tx.send(Ok(event)).await.is_err() {
        tracing::debug!("runtime channel closed before late permission tool metadata was emitted");
    }
}
