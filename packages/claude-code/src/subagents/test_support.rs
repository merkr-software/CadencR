//! Replays CLI messages the way the session's message pump sends them.

use claude_agent_sdk_rs::SdkMessage;
use serde_json::Value;

use super::ClaudeSubagentState;
use crate::prompt_receipts::ClaudePromptReceipts;
use cadencr_agent_api::adapter::{RuntimeEvent, RuntimeSubagentPatch, RuntimeSubagentStatus};

/// The messages of a capture under `tests/fixtures/`.
macro_rules! capture {
    ($name:literal) => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/",
            $name,
            ".jsonl"
        ))
        .lines()
        .map(|line| serde_json::from_str(line).expect("valid capture line"))
        .collect::<Vec<serde_json::Value>>()
    };
}
pub(super) use capture;

pub(super) async fn replay(lines: impl IntoIterator<Item = Value>) -> Vec<RuntimeEvent> {
    let mut state = ClaudeSubagentState::default();
    let receipts = ClaudePromptReceipts::default();
    let mut events = Vec::new();
    for line in lines {
        let mut msg = SdkMessage::from_raw(line);
        events.extend(state.typed_fork_events_before(&mut msg, &receipts).await);
        events.push(state.normalize(msg).await);
    }
    events
}

/// Every patch reported, oldest first, all of the same carrier.
pub(super) fn patches(events: &[RuntimeEvent], carrier: &str) -> Vec<RuntimeSubagentPatch> {
    events
        .iter()
        .flat_map(|event| event.subagent_updates())
        .map(|update| {
            assert_eq!(update.tool_use_id, carrier);
            update.patch.clone()
        })
        .collect()
}

pub(super) fn statuses(patches: &[RuntimeSubagentPatch]) -> Vec<RuntimeSubagentStatus> {
    patches.iter().filter_map(|patch| patch.status).collect()
}
