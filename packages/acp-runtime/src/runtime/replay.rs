//! A `session/load` transcript replay as the messages the host imports.
//!
//! Tool names, inputs and results go through the mappers of a live session,
//! so an imported tool call reads like one that ran in CadencR.
//!
//! ACP dates no replayed message: `created_at` stays empty rather than
//! invented, and the replay order is the only order.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde_json::Value;

use super::events::session_update_to_events;
use super::events_stream_blocks::EventIndexer;
use super::events_tool_call_name::resolve_tool_name;
use super::events_tool_call_parent::parent_tool_use_id;
use super::provider_hooks::AcpProviderHooks;
use cadencr_acp::runtime::AcpReplay;
use cadencr_agent_api::adapter::{
    RuntimeContentBlock, RuntimeContentDelta, RuntimeEvent, RuntimeStreamEvent,
    RuntimeUserContentBlock,
};
use cadencr_agent_api::history::ImportedMessage;

pub struct ReplayProjection {
    hooks: Arc<dyn AcpProviderHooks>,
    indexer: EventIndexer,
    messages: Vec<ImportedMessage>,
    /// `messageId` of the text block the next chunk may continue.
    open_block: Option<Option<String>>,
    /// Position in `messages` of each tool call, and of its result.
    calls: HashMap<String, usize>,
    results: HashMap<String, usize>,
    call_of_stream_index: HashMap<u64, usize>,
    /// Calls a sub-agent made: its carrier's result stands for them.
    nested: HashSet<String>,
    retained_bytes: usize,
}

impl ReplayProjection {
    pub fn new(hooks: Arc<dyn AcpProviderHooks>) -> Self {
        Self {
            hooks,
            indexer: EventIndexer::default(),
            messages: Vec::new(),
            open_block: None,
            calls: HashMap::new(),
            results: HashMap::new(),
            call_of_stream_index: HashMap::new(),
            nested: HashSet::new(),
            retained_bytes: 0,
        }
    }

    /// Chunks of one message follow each other; a change of author, of kind or
    /// of `messageId` starts another.
    fn append_text(&mut self, role: &str, kind: &str, text: &str, message_id: Option<&str>) {
        if text.is_empty() {
            return;
        }
        self.retained_bytes += text.len();
        let continues = self
            .open_block
            .as_ref()
            .is_some_and(|open| open.as_deref() == message_id);
        if continues {
            if let Some(last) = self
                .messages
                .last_mut()
                .filter(|last| last.role == role && last.message_type == kind)
            {
                last.content.push_str(text);
                return;
            }
        }
        self.open_block = Some(message_id.map(ToOwned::to_owned));
        self.messages.push(message(role, kind, text.to_string()));
    }

    fn push_user_chunk(&mut self, body: &Value) {
        // A user message opens a turn: per-turn mapper state starts over.
        drop(self.indexer.drain_open_blocks(None));
        let Some(content) = body.get("content") else {
            return;
        };
        if let Some(text) = user_text(content) {
            self.append_text("user", "text", &text, message_id(body));
        }
    }

    fn push_tool_update(&mut self, kind: &str, params: &Value, body: &Value) {
        let Some(id) = tool_call_id(body) else {
            return;
        };
        if parent_tool_use_id(body).is_some() {
            self.nested.insert(id.to_string());
        }
        if self.nested.contains(id) {
            return;
        }
        self.open_block = None;
        if kind == "tool_call" {
            let started = self.map(params);
            self.apply(started);
        }
        if !self.calls.contains_key(id) && !self.indexer.is_tool_call_suppressed(id) {
            // A question has no live tool block, and some agents replay a call
            // as a single update.
            let name = resolve_tool_name(body, self.hooks.as_ref());
            self.indexer.record_tool_name(id, &name);
            self.upsert_call(id, &name, &Value::Null);
        }
        // A replayed `tool_call` may carry its result at once.
        let mut update = params.clone();
        match update.pointer_mut("/update/sessionUpdate") {
            Some(kind) => *kind = "tool_call_update".into(),
            None => return,
        }
        let updated = self.map(&update);
        self.apply(updated);
        self.refresh_call(id);
        self.settle_call(id, body);
    }

    fn map(&mut self, params: &Value) -> Vec<RuntimeEvent> {
        session_update_to_events(params, &mut self.indexer, None, None, self.hooks.as_ref()).events
    }

    fn apply(&mut self, events: Vec<RuntimeEvent>) {
        for event in events {
            match event.stream_event() {
                Some(RuntimeStreamEvent::ContentBlockStart {
                    index,
                    block: RuntimeContentBlock::ToolUse { id, name, input },
                }) => {
                    let position = self.upsert_call(id, name, input);
                    self.call_of_stream_index.insert(*index, position);
                }
                Some(RuntimeStreamEvent::ContentBlockDelta {
                    index,
                    delta: RuntimeContentDelta::InputJson { partial_json },
                }) => {
                    if let Some(position) = self.call_of_stream_index.get(index) {
                        self.set_content(*position, partial_json.clone());
                    }
                }
                _ => {}
            }
            let Some(user) = event.user_message() else {
                continue;
            };
            for block in &user.content {
                if let RuntimeUserContentBlock::ToolResult {
                    tool_use_id: Some(id),
                    is_error,
                    content,
                } = block
                {
                    self.upsert_result(id, *is_error, tool_text(content));
                }
            }
        }
    }

    fn upsert_call(&mut self, id: &str, name: &str, input: &Value) -> usize {
        let position = *self.calls.entry(id.to_string()).or_insert_with(|| {
            self.messages.push(ImportedMessage {
                tool_use_id: Some(id.to_string()),
                ..message("assistant", "tool_call", String::new())
            });
            self.messages.len() - 1
        });
        self.messages[position].tool_name = Some(name.to_string());
        let input = match input {
            Value::Null => "{}".to_string(),
            input => input.to_string(),
        };
        self.set_content(position, input);
        position
    }

    /// The input as the mapper last merged it, for a call without a block.
    fn refresh_call(&mut self, id: &str) {
        let input = self.indexer.tool_input_for(id).map(Value::to_string);
        if let (Some(position), Some(input)) = (self.calls.get(id).copied(), input) {
            self.set_content(position, input);
        }
    }

    /// A call that ended without any output still ended.
    fn settle_call(&mut self, id: &str, body: &Value) {
        let status = body.get("status").and_then(Value::as_str);
        let ended = matches!(status, Some("completed" | "failed"));
        if ended && self.calls.contains_key(id) && !self.results.contains_key(id) {
            self.upsert_result(id, status == Some("failed"), String::new());
        }
    }

    /// An agent may repeat a growing output: the last one is the result.
    fn upsert_result(&mut self, id: &str, is_error: bool, content: String) {
        let position = *self.results.entry(id.to_string()).or_insert_with(|| {
            self.messages.push(ImportedMessage {
                tool_use_id: Some(id.to_string()),
                ..message("tool", "tool_result", String::new())
            });
            self.messages.len() - 1
        });
        let kind = if is_error {
            "tool_error"
        } else {
            "tool_result"
        };
        self.messages[position].message_type = kind.to_string();
        self.set_content(position, content);
    }

    fn set_content(&mut self, position: usize, content: String) {
        let slot = &mut self.messages[position].content;
        self.retained_bytes = self.retained_bytes - slot.len() + content.len();
        *slot = content;
    }
}

impl AcpReplay for ReplayProjection {
    fn push(&mut self, params: &Value) -> bool {
        let Some(body) = params.get("update") else {
            return false;
        };
        let kind = body
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match kind {
            "tool_call" | "tool_call_update" => self.push_tool_update(kind, params, body),
            "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk"
                if parent_tool_use_id(body).is_some() => {}
            "user_message_chunk" => self.push_user_chunk(body),
            "agent_message_chunk" | "agent_thought_chunk" => {
                for event in self.map(params) {
                    if let Some(RuntimeStreamEvent::ContentBlockDelta { delta, .. }) =
                        event.stream_event()
                    {
                        let (kind, text) = match delta {
                            RuntimeContentDelta::Text { text } => ("text", text),
                            RuntimeContentDelta::Thinking { thinking } => ("thinking", thinking),
                            RuntimeContentDelta::InputJson { .. } => continue,
                        };
                        self.append_text("assistant", kind, text, message_id(body));
                    }
                }
            }
            "plan" => {
                self.open_block = None;
                let events = self.map(params);
                self.apply(events);
            }
            _ => return false,
        }
        true
    }

    fn retained_bytes(&self) -> usize {
        self.retained_bytes
    }

    fn finish(self: Box<Self>) -> Vec<ImportedMessage> {
        self.messages
    }
}

fn message(role: &str, kind: &str, content: String) -> ImportedMessage {
    ImportedMessage {
        role: role.to_string(),
        content,
        message_type: kind.to_string(),
        tool_name: None,
        tool_use_id: None,
        model: None,
        created_at: None,
    }
}

fn message_id(body: &Value) -> Option<&str> {
    body.get("messageId").and_then(Value::as_str)
}

fn tool_call_id(body: &Value) -> Option<&str> {
    body.get("toolCallId")
        .or_else(|| body.get("toolUseId"))
        .and_then(Value::as_str)
}

/// The text of a user block, or the link to an attached file. Images, audio
/// and embedded files have no text to import.
fn user_text(content: &Value) -> Option<String> {
    let field = |name| content.get(name).and_then(Value::as_str);
    match field("type") {
        Some("text") => field("text").map(ToOwned::to_owned),
        Some("resource_link") => {
            let uri = field("uri")?;
            Some(format!("[{}]({uri})", field("name").unwrap_or(uri)))
        }
        _ => content.as_str().map(ToOwned::to_owned),
    }
}

fn tool_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::super::standard_hooks::StandardAcpHooks;
    use super::*;
    use serde_json::json;

    fn project(updates: &[Value]) -> Vec<(String, String, String)> {
        replay(updates)
            .into_iter()
            .map(|it| (it.role, it.message_type, it.content))
            .collect()
    }

    fn replay(updates: &[Value]) -> Vec<ImportedMessage> {
        let mut projection = Box::new(ReplayProjection::new(Arc::new(StandardAcpHooks)));
        for update in updates {
            projection.push(&json!({ "sessionId": "s", "update": update }));
        }
        let bytes = projection.retained_bytes();
        let messages = projection.finish();
        assert_eq!(
            bytes,
            messages.iter().map(|it| it.content.len()).sum::<usize>()
        );
        messages
    }

    fn chunk(kind: &str, text: &str) -> Value {
        json!({ "sessionUpdate": kind, "content": { "type": "text", "text": text } })
    }

    fn row(role: &str, kind: &str, content: &str) -> (String, String, String) {
        (role.into(), kind.into(), content.into())
    }

    #[test]
    fn chunks_join_into_messages_and_split_on_author_kind_and_message_id() {
        let mut second = chunk("user_message_chunk", "second");
        second["messageId"] = "m2".into();
        assert_eq!(
            project(&[
                chunk("user_message_chunk", "fir"),
                chunk("user_message_chunk", "st"),
                second,
                chunk("agent_thought_chunk", "hm"),
                chunk("agent_thought_chunk", "m"),
                chunk("agent_message_chunk", "Hel"),
                json!({ "sessionUpdate": "available_commands_update", "availableCommands": [] }),
                chunk("agent_message_chunk", "lo"),
                chunk("user_message_chunk", "again"),
            ]),
            [
                row("user", "text", "first"),
                row("user", "text", "second"),
                row("assistant", "thinking", "hmm"),
                row("assistant", "text", "Hello"),
                row("user", "text", "again"),
            ]
        );
    }

    #[test]
    fn a_tool_call_keeps_its_place_its_last_input_and_its_last_result() {
        let messages = replay(&[
            chunk("agent_message_chunk", "before"),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "ls",
                    "kind": "execute", "status": "pending" }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1",
                    "rawInput": { "command": "ls" } }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "in_progress",
                    "content": [{ "type": "text", "text": "a" }] }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed",
                    "content": [{ "type": "text", "text": "a\nb" }] }),
            chunk("agent_message_chunk", "after"),
        ]);
        let kinds: Vec<_> = messages.iter().map(|it| it.message_type.as_str()).collect();
        assert_eq!(kinds, ["text", "tool_call", "tool_result", "text"]);
        assert_eq!(messages[1].tool_name.as_deref(), Some("Bash"));
        assert_eq!(messages[1].tool_use_id.as_deref(), Some("t1"));
        let input: Value = serde_json::from_str(&messages[1].content).unwrap();
        assert_eq!(input["command"], "ls");
        assert_eq!(messages[2].role, "tool");
        assert_eq!(messages[2].tool_use_id.as_deref(), Some("t1"));
        assert_eq!(messages[2].content, "a\nb");
        assert!(messages.iter().all(|it| it.created_at.is_none()));
    }

    #[test]
    fn calls_replayed_in_one_message_keep_their_outcome() {
        let messages = replay(&[
            json!({ "sessionUpdate": "tool_call", "toolCallId": "done", "title": "Read a.rs",
                    "kind": "read", "status": "completed", "rawInput": { "path": "a.rs" },
                    "content": [{ "type": "text", "text": "fn a() {}" }] }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "silent", "title": "rm a.rs",
                    "kind": "delete", "status": "failed" }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "update-only",
                    "kind": "execute", "status": "completed", "rawInput": { "command": "id" },
                    "rawOutput": { "code": 0 } }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "ask", "name": "AskUserQuestion",
                    "title": "Which?", "rawInput": { "questions": [] }, "status": "completed",
                    "content": [{ "type": "text", "text": "Blue" }] }),
        ]);
        let rows: Vec<_> = messages
            .iter()
            .map(|it| {
                (
                    it.message_type.as_str(),
                    it.tool_use_id.as_deref().unwrap(),
                    it.tool_name.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            rows,
            [
                ("tool_call", "done", Some("Read")),
                ("tool_result", "done", None),
                ("tool_call", "silent", Some("Delete")),
                ("tool_error", "silent", None),
                ("tool_call", "update-only", Some("Bash")),
                ("tool_result", "update-only", None),
                ("tool_call", "ask", Some("AskUserQuestion")),
                ("tool_result", "ask", None),
            ]
        );
        assert_eq!(messages[1].content, "fn a() {}");
        assert!(messages[4].content.contains("\"command\":\"id\""));
        assert_eq!(messages[5].content, r#"{"code":0}"#);
        assert!(messages[6].content.contains("questions"));
        assert_eq!(messages[7].content, "Blue");
    }

    #[test]
    fn plans_read_as_todos_and_a_sub_agents_own_work_is_left_out() {
        let messages = replay(&[
            json!({ "sessionUpdate": "plan", "entries": [{ "content": "Fix it", "status": "completed" }] }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "child", "parentToolCallId": "carrier",
                    "title": "ls", "kind": "execute" }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "child", "status": "completed",
                    "content": [{ "type": "text", "text": "a" }] }),
        ]);
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].tool_name.as_deref(), Some("TodoWrite"));
        assert!(messages[0].content.contains("Fix it"));
    }

    #[test]
    fn attached_files_keep_their_link_and_other_blocks_have_no_text() {
        let user = |content| json!({ "sessionUpdate": "user_message_chunk", "content": content });
        assert_eq!(
            project(&[
                user(json!({ "type": "text", "text": "read " })),
                user(json!({ "type": "resource_link", "name": "a.rs", "uri": "file:///a.rs" })),
                user(json!({ "type": "image", "data": "AAAA", "mimeType": "image/png" })),
            ]),
            [row("user", "text", "read [a.rs](file:///a.rs)")]
        );
    }
}
