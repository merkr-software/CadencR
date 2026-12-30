//! Port of the shared `buildBlocks` from the desktop side: turns a flat
//! `agent_messages` stream into the nested `AgentBlock` tree the frontend
//! renders. Heavy per-type logic for tool_call / tool_result lives in the
//! sibling `tool_blocks` module so this file stays under the 400-line cap.

use std::collections::HashMap;

use super::super::models::*;
use super::block_conversion::convert_block;
use super::tool_blocks::{handle_tool_call, handle_tool_result};
use super::wire_preview::CONTENT_PREVIEW_MAX_BYTES;

pub(super) struct MutableBlock {
    pub(super) id: String,
    pub(super) message_uuid: Option<String>,
    pub(super) prompt_delivery_state: Option<UserMessageDeliveryState>,
    pub(super) received_through: Option<i64>,
    pub(super) type_: String,
    pub(super) content: String,
    pub(super) tool_name: Option<String>,
    pub(super) tool_use_id: Option<String>,
    pub(super) parent_tool_use_id: Option<String>,
    pub(super) is_error: Option<bool>,
    pub(super) source_tool_name: Option<String>,
    pub(super) created_at: Option<String>,
    pub(super) model: Option<String>,
    pub(super) origin: Option<AgentMessageOrigin>,
    /// The registry has a run for this row's call (`AgentBlock::subagent`).
    pub(super) subagent: bool,
    pub(super) has_child_slots: bool, // sub-agent carriers get child slots
    pub(super) child_indices: Vec<usize>,
    pub(super) truncated_content: Option<bool>,
    /// The last row of a text or thinking block (`AgentBlock::last_message_id`).
    pub(super) last_message_id: Option<i64>,
}

/// Push `block` and link it to its parent (or root) list. Returns the
/// new index. Shared by the simple branches that don't merge with prior
/// blocks.
fn push_block(
    block: MutableBlock,
    parent_idx: Option<usize>,
    all: &mut Vec<MutableBlock>,
    root_indices: &mut Vec<usize>,
) -> usize {
    let new_idx = all.len();
    all.push(block);
    if let Some(pidx) = parent_idx {
        all[pidx].child_indices.push(new_idx);
    } else {
        root_indices.push(new_idx);
    }
    new_idx
}

/// `text`/`text_delta` and `thinking`/`thinking_delta` share the same
/// "merge into preceding sibling of the same type, else push" behavior.
/// `include_model` is true only for text (the streaming text path tracks the
/// model used for each turn; thinking deltas don't). What the agent wrote on
/// each side of a message it took in (`receipts`) stays apart: the message
/// reads between the two.
#[bon::builder]
fn push_or_merge_streaming(
    block_type: &str,
    msg: &AgentMessageRow,
    id: String,
    parent_id: Option<&str>,
    parent_idx: Option<usize>,
    include_model: bool,
    receipts: &[i64],
    all: &mut Vec<MutableBlock>,
    root_indices: &mut Vec<usize>,
) {
    let last_idx_opt = if let Some(pidx) = parent_idx {
        all[pidx].child_indices.last().copied()
    } else {
        root_indices.last().copied()
    };
    let should_merge = last_idx_opt.is_some_and(|li| {
        all[li].type_ == block_type
            && all[li].parent_tool_use_id.as_deref() == parent_id
            && all[li].content.len().saturating_add(msg.content.len()) <= CONTENT_PREVIEW_MAX_BYTES
            && !receipts
                .iter()
                .any(|through| all[li].last_message_id <= Some(*through) && *through < msg.id)
    });

    if should_merge {
        let last_idx = last_idx_opt.unwrap();
        all[last_idx].content.push_str(&msg.content);
        all[last_idx].last_message_id = Some(msg.id);
        return;
    }
    push_block(
        MutableBlock {
            id,
            message_uuid: msg.message_uuid.clone(),
            prompt_delivery_state: msg
                .delivery_state
                .as_deref()
                .and_then(UserMessageDeliveryState::from_db),
            received_through: None,
            type_: block_type.to_string(),
            content: msg.content.clone(),
            tool_name: None,
            tool_use_id: None,
            parent_tool_use_id: msg.parent_tool_use_id.clone(),
            is_error: None,
            source_tool_name: None,
            created_at: msg.created_at.clone(),
            model: if include_model {
                msg.model.clone()
            } else {
                None
            },
            origin: msg.origin.clone(),
            subagent: false,
            has_child_slots: false,
            child_indices: Vec::new(),
            truncated_content: None,
            last_message_id: Some(msg.id),
        },
        parent_idx,
        all,
        root_indices,
    );
}

/// Build a `MutableBlock` for the simple "just push it" branches
/// (`user_message`, `error`, `compact_divider`, `clear_divider`).
fn make_simple_block(
    type_: &str,
    content: String,
    msg: &AgentMessageRow,
    id: String,
    is_error: Option<bool>,
    include_created_at: bool,
) -> MutableBlock {
    MutableBlock {
        id,
        message_uuid: msg.message_uuid.clone(),
        prompt_delivery_state: msg
            .delivery_state
            .as_deref()
            .and_then(UserMessageDeliveryState::from_db),
        received_through: msg.received_through,
        type_: type_.to_string(),
        content,
        tool_name: None,
        tool_use_id: None,
        parent_tool_use_id: msg.parent_tool_use_id.clone(),
        is_error,
        source_tool_name: None,
        created_at: if include_created_at {
            msg.created_at.clone()
        } else {
            None
        },
        model: None,
        origin: msg.origin.clone(),
        subagent: false,
        has_child_slots: false,
        child_indices: Vec::new(),
        truncated_content: None,
        last_message_id: None,
    }
}

pub(super) fn build_blocks(messages: &[AgentMessageRow]) -> Vec<AgentBlock> {
    let mut all: Vec<MutableBlock> = Vec::new();
    let mut tool_use_id_map: HashMap<String, usize> = HashMap::new();
    let mut root_indices: Vec<usize> = Vec::new();
    let receipts: Vec<i64> = messages
        .iter()
        .filter_map(|msg| msg.received_through.filter(|through| *through > msg.id))
        .collect();

    for msg in messages {
        let id = format!("msg-{}", msg.id);
        let parent_id = msg.parent_tool_use_id.as_deref();
        let parent_idx = parent_id.and_then(|pid| tool_use_id_map.get(pid).copied());

        match msg.message_type.as_str() {
            "text" | "text_delta" => push_or_merge_streaming()
                .block_type("text")
                .msg(msg)
                .id(id)
                .maybe_parent_id(parent_id)
                .maybe_parent_idx(parent_idx)
                .include_model(true)
                .receipts(&receipts)
                .all(&mut all)
                .root_indices(&mut root_indices)
                .call(),
            "thinking" | "thinking_delta" => push_or_merge_streaming()
                .block_type("thinking")
                .msg(msg)
                .id(id)
                .maybe_parent_id(parent_id)
                .maybe_parent_idx(parent_idx)
                .include_model(false)
                .receipts(&receipts)
                .all(&mut all)
                .root_indices(&mut root_indices)
                .call(),
            "tool_call" => handle_tool_call(
                msg,
                id,
                parent_idx,
                &mut all,
                &mut tool_use_id_map,
                &mut root_indices,
            ),
            "tool_result" | "tool_error" => handle_tool_result(
                msg,
                id,
                parent_idx,
                &mut all,
                &mut tool_use_id_map,
                &mut root_indices,
            ),
            "user_message" => {
                push_block(
                    make_simple_block("user_message", msg.content.clone(), msg, id, None, true),
                    parent_idx,
                    &mut all,
                    &mut root_indices,
                );
            }
            "error" => {
                push_block(
                    make_simple_block("error", msg.content.clone(), msg, id, None, false),
                    parent_idx,
                    &mut all,
                    &mut root_indices,
                );
            }
            "compact_divider" => {
                push_block(
                    make_simple_block("compact_divider", msg.content.clone(), msg, id, None, false),
                    parent_idx,
                    &mut all,
                    &mut root_indices,
                );
            }
            "turn_interrupted" => {
                push_block(
                    // Its cause: empty for a user stop (a sleep included), `restart` or
                    // `quit` when Cadencr cut the turn off, `compact` for a
                    // compaction stopped before it began.
                    make_simple_block("turn_interrupted", msg.content.clone(), msg, id, None, true),
                    parent_idx,
                    &mut all,
                    &mut root_indices,
                );
            }
            // Rows Cadencr writes itself: a turn's closing line and a model
            // switch the CLI reported. Content is their JSON detail.
            "turn_summary" | "model_switch" => {
                push_block(
                    make_simple_block(&msg.message_type, msg.content.clone(), msg, id, None, true),
                    parent_idx,
                    &mut all,
                    &mut root_indices,
                );
            }
            "clear_divider" => {
                push_block(
                    make_simple_block("clear_divider", String::new(), msg, id, None, false),
                    parent_idx,
                    &mut all,
                    &mut root_indices,
                );
            }
            _ => {}
        }
    }

    root_indices
        .iter()
        .map(|&idx| convert_block(idx, &all))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;

    #[test]
    fn test_build_blocks_empty() {
        let blocks = build_blocks(&[]);
        assert!(blocks.is_empty());
    }

    #[test]
    fn turn_summaries_and_model_switches_are_returned_as_their_own_rows() {
        let msgs = vec![
            make_message(1, 1, "model_switch", r#"{"from":"a","to":"b"}"#),
            make_message(2, 1, "text", "hello"),
            make_message(3, 1, "turn_summary", r#"{"totalMs":1000}"#),
        ];
        let blocks = build_blocks(&msgs);
        let types: Vec<&str> = blocks.iter().map(|block| block.type_.as_str()).collect();
        assert_eq!(types, ["model_switch", "text", "turn_summary"]);
        assert_eq!(blocks[2].id, "msg-3");
        assert_eq!(blocks[2].content, r#"{"totalMs":1000}"#);
    }

    #[test]
    fn text_written_around_the_receipt_of_a_message_stays_in_two_blocks() {
        let mut prompt = make_message(2, 1, "user_message", "stop there");
        prompt.received_through = Some(4);
        let blocks = build_blocks(&[
            make_message(1, 1, "text", "a"),
            prompt,
            make_message(3, 1, "text", "b"),
            make_message(4, 1, "text", "c"),
            make_message(5, 1, "text", "d"),
            make_message(6, 1, "text", "e"),
        ]);
        let contents: Vec<&str> = blocks.iter().map(|block| block.content.as_str()).collect();
        assert_eq!(contents, ["a", "stop there", "bc", "de"]);
        assert_eq!(blocks[1].received_through, Some(4));
    }

    #[test]
    fn test_build_blocks_single_text() {
        let msgs = vec![make_message(1, 1, "text", "hello world")];
        let blocks = build_blocks(&msgs);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].type_, "text");
        assert_eq!(blocks[0].content, "hello world");
    }

    #[test]
    fn test_build_blocks_text_merging() {
        let msgs = vec![
            make_message(1, 1, "text", "hello"),
            make_message(2, 1, "text", " world"),
        ];
        let blocks = build_blocks(&msgs);
        assert_eq!(blocks.len(), 1, "consecutive text blocks should merge");
        assert_eq!(blocks[0].content, "hello world");
        assert_eq!(blocks[0].last_message_id, Some(2));
        let wire = serde_json::to_value(&blocks[0]).unwrap();
        assert!(wire.get("last_message_id").is_none(), "server-side only");
    }

    #[test]
    fn test_build_blocks_thinking_merging() {
        let msgs = vec![
            make_message(1, 1, "thinking", "first thought"),
            make_message(2, 1, "thinking", " second thought"),
        ];
        let blocks = build_blocks(&msgs);
        assert_eq!(blocks.len(), 1, "consecutive thinking blocks should merge");
        assert_eq!(blocks[0].type_, "thinking");
        assert_eq!(blocks[0].content, "first thought second thought");
    }

    #[test]
    fn oversized_streaming_rows_remain_separate_for_full_content_roundtrip() {
        let first = "a".repeat(CONTENT_PREVIEW_MAX_BYTES + 1);
        let messages = vec![
            make_message(41, 1, "text", &first),
            make_message(42, 1, "text_delta", "tail"),
        ];

        let blocks = build_blocks(&messages);

        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].id, "msg-41");
        assert_eq!(blocks[0].truncated_content, Some(true));
        assert_eq!(blocks[1].id, "msg-42");
        assert_eq!(blocks[1].content, "tail");
    }

    #[test]
    fn test_build_blocks_mixed_sequence() {
        let msgs = vec![
            make_message(1, 1, "text", "Starting"),
            make_message_full(2, 1, "tool_call", "{}", Some("Bash"), Some("tu-1"), None),
            make_message_full(3, 1, "tool_result", "done", None, Some("tu-1"), None),
            make_message(4, 1, "text", "Done"),
        ];
        let blocks = build_blocks(&msgs);
        assert_eq!(blocks.len(), 4);
        assert_eq!(blocks[0].type_, "text");
        assert_eq!(blocks[1].type_, "tool_call");
        assert_eq!(blocks[2].type_, "tool_result");
        assert_eq!(blocks[3].type_, "text");
    }

    #[test]
    fn test_build_blocks_user_message() {
        let msgs = vec![
            make_message(1, 1, "user_message", "Hello from user"),
            make_message(2, 1, "text", "Hello from assistant"),
        ];
        let blocks = build_blocks(&msgs);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].type_, "user_message");
        assert_eq!(blocks[0].content, "Hello from user");
        assert_eq!(blocks[1].type_, "text");
        assert_eq!(blocks[1].content, "Hello from assistant");
    }

    #[test]
    fn test_build_blocks_user_message_preserves_origin() {
        let mut msg = make_message(1, 1, "user_message", "Delegated prompt");
        msg.origin = Some(AgentMessageOrigin {
            origin_kind: "session_generated".to_string(),
            source_session_id: Some(123),
            source_feature_id: Some(45),
            source_project_id: Some(6),
            source_message_id: Some(789),
            note: Some("spawned helper".to_string()),
            created_at: Some("2026-06-18T12:00:00Z".to_string()),
        });

        let blocks = build_blocks(&[msg]);

        let origin = blocks[0].origin.as_ref().expect("origin");
        assert_eq!(origin.origin_kind, "session_generated");
        assert_eq!(origin.source_session_id, Some(123));
        assert_eq!(origin.note.as_deref(), Some("spawned helper"));
    }

    #[test]
    fn test_build_blocks_user_message_not_merged_with_text() {
        // User messages should never merge with adjacent text blocks
        let msgs = vec![
            make_message(1, 1, "text", "Assistant text"),
            make_message(2, 1, "user_message", "User prompt"),
            make_message(3, 1, "text", "More assistant text"),
        ];
        let blocks = build_blocks(&msgs);
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0].type_, "text");
        assert_eq!(blocks[1].type_, "user_message");
        assert_eq!(blocks[2].type_, "text");
    }

    #[test]
    fn test_build_blocks_error_message_becomes_error_block() {
        // Persisted error messages surface as their own `error` block kind in
        // the API response (the frontend renders them with a dedicated UI).
        let msgs = vec![make_message(1, 1, "error", "OpenCode stream failed")];
        let blocks = build_blocks(&msgs);

        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].type_, "error");
        assert_eq!(blocks[0].content, "OpenCode stream failed");
    }
}
