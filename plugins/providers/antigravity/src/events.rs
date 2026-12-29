//! Translate Antigravity's tool payloads at the ACP boundary.
//!
//! Standard session notifications and responses retain their original order
//! and identifiers. The relay owns transport and session configuration.

mod detached;
pub(crate) mod mcp;
mod permissions;
mod questions;
mod receipts;
mod steps;
mod subagents;
pub(crate) mod tools;
mod working;

use std::collections::HashMap;
use std::path::PathBuf;

use serde_json::{json, Value};
use tokio::time::Instant;

use self::questions::Question;
pub(crate) use self::receipts::{
    extract_user_request_text, ObservedUserInput, ReceiptOperation, ReceiptTracker,
};
pub(crate) use self::subagents::{
    native_brain, native_data_flags, open_file, parent_transcript, uuid_segment, SubagentOperation,
    SubagentTracker,
};
pub(crate) use self::tools::saved_call;
use crate::guardrails::{self, GuardrailContext, Verdict};

pub(crate) enum AgentAction {
    ForwardToHost,
    ReplyToChild(Value),
}

#[derive(Default)]
pub(crate) struct EventMapper {
    detached: detached::Replies,
    working: working::Working,
    mcp: mcp::SessionServers,
    questions: HashMap<String, Question>,
    receipts: receipts::PromptReceipts,
    subagents: subagents::Subagents,
}

impl EventMapper {
    pub(crate) fn new(brain: Option<PathBuf>) -> Self {
        Self {
            receipts: receipts::PromptReceipts::with_brain(brain),
            ..Self::default()
        }
    }

    pub(crate) fn set_mcp_config_home(&mut self, home: PathBuf) {
        self.mcp.home = Some(home);
    }

    pub(crate) fn map_agent_with_guardrails(
        &mut self,
        message: &mut Value,
        guardrails: Option<&GuardrailContext<'_>>,
    ) -> AgentAction {
        self.map_agent_inner(message, guardrails)
    }

    #[cfg(test)]
    pub(crate) fn map_agent(&mut self, message: &mut Value) -> AgentAction {
        self.map_agent_inner(message, None)
    }

    fn map_agent_inner(
        &mut self,
        message: &mut Value,
        guardrails: Option<&GuardrailContext<'_>>,
    ) -> AgentAction {
        match message.get("method").and_then(Value::as_str) {
            Some("session/update") => {
                self.subagents.observe_update(message);
                self.receipts.observe_update(message);
                if !self.working.observe_update(message) {
                    self.detached.observe_update(message, Instant::now);
                }
                let names = self.mcp.for_params(message.get("params"));
                if let Some(update) = message.pointer_mut("/params/update") {
                    tools::normalize_update(update, names);
                }
                AgentAction::ForwardToHost
            }
            Some("session/request_permission") => self.map_permission(message, guardrails),
            Some("$/cancel_request") => {
                if let Some(id) = message.pointer("/params/requestId") {
                    self.questions.remove(&id.to_string());
                }
                AgentAction::ForwardToHost
            }
            None => {
                self.mcp.observe_response(message);
                self.receipts.observe_response(message);
                match self.detached.observe_response(message) {
                    Some(detached::PromptEnd::Completed(ended)) => {
                        self.working
                            .end_prompt(&ended, message.get_mut("result"), true);
                    }
                    Some(detached::PromptEnd::Interrupted(ended)) => {
                        self.interrupt_request(&ended, message.get_mut("result"));
                    }
                    None => {}
                }
                AgentAction::ForwardToHost
            }
            _ => AgentAction::ForwardToHost,
        }
    }

    pub(crate) fn map_host(&mut self, message: &mut Value) {
        self.subagents.observe_request(message);
        self.receipts.observe_request(message);
        if message["method"] == "$/cancel_request" {
            if let Some(ended) = message
                .pointer("/params/requestId")
                .and_then(|id| self.detached.remove_prompt(id))
            {
                self.interrupt_request(&ended, None);
            }
        } else {
            let generation = self.detached.observe_request(message);
            self.working.observe_request(message, generation);
        }
        self.mcp.observe_request(message);
        if message.get("method").is_none() {
            let question = message
                .get("id")
                .and_then(|id| self.questions.remove(&id.to_string()));
            if let (Some(question), Some(result)) = (question, message.get_mut("result")) {
                *result = question.native_response(result);
            }
        }
    }

    fn interrupt_request(&mut self, ended: &detached::EndedPrompt, result: Option<&mut Value>) {
        if self.working.end_prompt(ended, result, false) {
            self.detached.allow_detached(&ended.session);
        }
    }

    /// Journal work queued for the relay's next read.
    pub(crate) fn has_journal_operations(&self) -> bool {
        self.subagents.has_operations() || self.receipts.has_operations()
    }

    pub(crate) fn take_subagent_operations(&mut self) -> Vec<SubagentOperation> {
        self.subagents.take_operations()
    }

    pub(crate) fn take_receipt_operations(&mut self) -> Vec<ReceiptOperation> {
        self.receipts.take_operations()
    }

    pub(crate) fn observe_user_input(&mut self, input: ObservedUserInput) -> Option<Value> {
        self.receipts.observe_user_input(input)
    }

    pub(crate) fn can_forward_subagent(&self, frame: &Value) -> bool {
        self.subagents.can_forward(frame)
    }

    pub(crate) fn detached_reply_deadline(&self) -> Option<Instant> {
        self.detached.next_deadline()
    }

    pub(crate) fn next_deadline(&self) -> Option<Instant> {
        self.detached_reply_deadline()
            .into_iter()
            .chain(self.working.wake_deadline(&self.detached))
            .min()
    }

    pub(crate) fn take_completed_detached_reply(&mut self, now: Instant) -> Option<Value> {
        let mut frame = self.detached.take_completed(now)?;
        let session = frame.pointer("/params/sessionId")?.as_str()?.to_owned();
        self.working
            .decorate_boundary(&session, &mut frame["params"]["update"]);
        Some(frame)
    }

    pub(crate) fn take_finished_work(&mut self) -> Option<Value> {
        self.working.take_finished(&self.detached, Instant::now())
    }

    pub(crate) fn has_work_release(&self) -> bool {
        self.working.has_releases(&self.detached)
    }

    pub(crate) fn observe_child(&mut self, frame: &mut Value) {
        let parent_acted = frame
            .as_object_mut()
            .and_then(|object| object.remove(subagents::PARENT_ACTED))
            .is_some_and(|value| value == Value::Bool(true));
        self.working.observe_child(frame, parent_acted);
        let names = self.mcp.for_params(frame.get("params"));
        if let Some(update) = frame.pointer_mut("/params/update") {
            // Nested launches remain child actions, not additional root agent
            // cards, and a child's steps must not replace the root's todo list.
            if !update
                .as_object()
                .and_then(tools::call_name)
                .is_some_and(|name| tools::is_subagent_launch(name) || name == steps::TOOL_NAME)
            {
                tools::normalize_update(update, names);
            }
        }
    }

    pub(crate) fn forget_child(&mut self, session: &str, carrier: &str) {
        self.working.forget_child(session, carrier);
    }

    fn map_permission(
        &mut self,
        message: &mut Value,
        guardrails: Option<&GuardrailContext<'_>>,
    ) -> AgentAction {
        let raw_id = message
            .get("id")
            .filter(|id| id.is_string() || id.is_number())
            .cloned();
        let id = raw_id.as_ref().map(Value::to_string);
        let Some(params) = message.get_mut("params") else {
            return AgentAction::ForwardToHost;
        };
        let mut verified = None;
        if let (Some(id), Some(question)) = (id, Question::from_permission(params)) {
            question.rewrite_permission(params);
            self.questions.insert(id, question);
        } else {
            let names = self.mcp.for_params(Some(params));
            let native = self.mcp.native(params);
            let ordinary = permissions::ordinary_once(params);
            let mut names_consistent = false;
            if let Some(call) = params.get_mut("toolCall") {
                // Verify wire name/toolName consistency BEFORE normalization
                // rewrites both keys to the same normalized tool name.
                names_consistent = call
                    .as_object()
                    .and_then(tools::consistent_call_name)
                    .is_some();
                if ordinary && names_consistent {
                    verified = mcp::approval_name(call, names, native);
                }
                tools::normalize_permission(call, names);
            }
            if names_consistent {
                if let (Some(ctx), Some(id)) = (guardrails, raw_id) {
                    match guardrails::evaluate(ctx, params, ordinary, verified.as_deref()) {
                        Verdict::AllowOnce(option_id) => {
                            return AgentAction::ReplyToChild(guardrails::allow_once_response(
                                &id, &option_id,
                            ));
                        }
                        Verdict::Deny(reason) => {
                            eprintln!(
                                "Antigravity access guardrail blocked permission request: {reason}"
                            );
                            return AgentAction::ReplyToChild(guardrails::deny_response(
                                &id, params, &reason,
                            ));
                        }
                        Verdict::AskUser => {}
                    }
                }
            }
            permissions::display_security_warnings(params);
        }
        cadencr_provider_sdk::meta::set_attached_mcp_approval(params, verified.as_deref());
        AgentAction::ForwardToHost
    }
}

pub(crate) fn request_id(id: Option<&Value>) -> Option<String> {
    id.filter(|id| id.is_string() || id.is_number())
        .map(Value::to_string)
}

fn validated_session_id(message: &Value) -> Option<&str> {
    message
        .pointer("/params/sessionId")
        .and_then(Value::as_str)
        .filter(|id| subagents::uuid_segment(id))
}

fn is_terminal_tool_status(status: Option<&str>) -> bool {
    matches!(status, Some("completed" | "failed" | "cancelled"))
}

fn session_update(session: &str, update: Value) -> Value {
    json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":session,"update":update}})
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn aborted_prompts_discard_current_commands_and_preserve_earlier_background_work() {
        let prompt = |id| json!({"id":id,"method":"session/prompt","params":{"sessionId":"root"}});
        let command = |id, status| {
            session_update(
                "root",
                json!({
                    "sessionUpdate":if status == "completed" { "tool_call_update" } else { "tool_call" },
                    "toolCallId":id, "name":"run_command","status":status
                }),
            )
        };
        for ending in [
            json!({"id":2,"error":{"code":-32603,"message":"failed"}}),
            json!({"id":2,"result":{"stopReason":"max_tokens"}}),
            json!({"id":2,"result":{"stopReason":"cancelled"}}),
            json!({"method":"$/cancel_request","params":{"requestId":2}}),
        ] {
            for settled_before_error in [true, false] {
                let mut mapper = EventMapper::default();
                mapper.map_host(&mut prompt(1));
                mapper.map_agent(&mut command("previous", "in_progress"));
                let mut boundary = json!({"id":1, "result":{"stopReason":"end_turn"}});
                mapper.map_agent(&mut boundary);
                assert_eq!(
                    boundary["result"]["_meta"]["cadencr"]["backgroundWorkPending"],
                    true
                );
                mapper.map_host(&mut prompt(2));
                if settled_before_error {
                    mapper.map_agent(&mut command("previous", "completed"));
                    assert!(mapper.take_finished_work().is_none());
                }
                mapper.map_agent(&mut command("interrupted", "in_progress"));
                let mut frame = ending.clone();
                if frame["method"] == "$/cancel_request" {
                    mapper.map_host(&mut frame);
                } else {
                    mapper.map_agent(&mut frame);
                }
                if frame.get("result").is_some() {
                    assert_eq!(
                        frame["result"]["stopReason"],
                        ending["result"]["stopReason"]
                    );
                    assert_eq!(
                        frame["result"]["_meta"]["cadencr"]["backgroundWorkPending"],
                        true
                    );
                } else {
                    assert_eq!(ending, frame);
                }
                if !settled_before_error {
                    assert!(mapper.take_finished_work().is_none());
                    mapper.map_agent(&mut command("previous", "completed"));
                }
                // Rejection cannot consume the earlier command's promised wake.
                assert!(mapper.take_finished_work().is_none());
                mapper.map_agent(&mut session_update("root", json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"The prior task finished."}})));
                mapper.map_agent(&mut session_update(
                    "root",
                    json!({"sessionUpdate":"usage_update","used":17,"size":1024}),
                ));
                let release = mapper
                    .take_completed_detached_reply(mapper.detached_reply_deadline().unwrap())
                    .unwrap();
                assert_eq!(
                    release["params"]["update"]["_meta"]["cadencr"]["backgroundWorkPending"],
                    false
                );
                assert!(mapper.take_finished_work().is_none());
                mapper.map_host(&mut prompt(3));
                let mut next = json!({"id":3,"result":{"stopReason":"end_turn"}});
                mapper.map_agent(&mut next);
                assert!(next["result"].get("_meta").is_none());
            }
        }
    }

    #[test]
    fn native_text_plan_usage_and_unknown_events_pass_through() {
        let mut mapper = EventMapper::default();
        for update in [
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"}}),
            json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"thought"}}),
            json!({"sessionUpdate":"usage_update","used":10,"size":100}),
            json!({"sessionUpdate":"plan","entries":[{"content":"Check","priority":"high","status":"pending"}]}),
            json!({"sessionUpdate":"_future","opaque":[1,2]}),
        ] {
            let frame = json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":update}});
            let mut mapped = frame.clone();
            mapper.map_agent(&mut mapped);
            assert_eq!(mapped, frame);
        }
        let response = json!({"jsonrpc":"2.0","id":"r","error":{"code":-32603,"message":"Failed to start","data":{"detail":1}}});
        let mut mapped = response.clone();
        mapper.map_agent(&mut mapped);
        assert_eq!(mapped, response);
    }

    #[test]
    fn ordinary_permissions_keep_the_native_request_id_and_choices() {
        let mut mapper = EventMapper::default();
        let request = json!({
            "jsonrpc":"2.0","id":"1","method":"session/request_permission","params":{
                "sessionId":"s","toolCall":{"name":"run_command","toolCallId":"call_1","status":"pending","rawInput":{"CommandLine":"printf fixture"}},
                "options":[{"kind":"allow_once","optionId":"allow","name":"Allow"},{"kind":"reject_once","optionId":"deny","name":"Deny"}]
            }
        });
        let mut mapped = request.clone();
        mapper.map_agent(&mut mapped);
        assert_eq!(mapped["id"], request["id"]);
        assert_eq!(mapped["params"]["options"], request["params"]["options"]);
        assert_eq!(mapped["params"]["toolCall"]["toolCallId"], "call_1");
        assert_eq!(mapped["params"]["toolCall"]["name"], "Bash");
        assert_eq!(
            mapped["params"]["toolCall"]["rawInput"]["command"],
            "printf fixture"
        );

        let reply = json!({"jsonrpc":"2.0","id":"1","result":{"outcome":{"outcome":"selected","optionId":"deny"}}});
        let mut mapped = reply.clone();
        mapper.map_host(&mut mapped);
        assert_eq!(mapped, reply);
    }

    #[test]
    fn only_a_real_permission_creates_a_fixed_choice_question() {
        let mut mapper = EventMapper::default();
        let notification = json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{
            "sessionUpdate":"tool_call_update","toolCallId":"call_1","name":"ask_question",
            "title":"Run ask_question","status":"pending",
            "rawInput":{"questions":[{"question":"Color?","options":["Red","Blue"],"is_multi_select":false}]}
        }}});
        let mut mapped = notification.clone();
        mapper.map_agent(&mut mapped);
        assert_eq!(mapped, notification);

        let mut request = json!({"jsonrpc":"2.0","id":"1","method":"session/request_permission","params":{
            "sessionId":"s","toolCall":{"toolCallId":"interaction_1","title":"Color?","status":"pending"},
            "options":[{"kind":"allow_once","optionId":"r","name":"Red"},{"kind":"allow_once","optionId":"b","name":"Blue"}]
        }});
        mapper.map_agent(&mut request);
        assert_eq!(request["params"]["toolCall"]["name"], "AskUserQuestion");
        assert_eq!(
            request.pointer("/params/toolCall/rawInput/questions/0/allowCustomAnswer"),
            Some(&json!(false))
        );
        let unrelated = json!({"jsonrpc":"2.0","id":1,"result":{}});
        let mut mapped = unrelated.clone();
        mapper.map_host(&mut mapped);
        assert_eq!(mapped, unrelated);

        let mut response = json!({"jsonrpc":"2.0","id":"1","result":{
            "outcome":{"outcome":"selected","optionId":"r"},
            "_meta":{"updatedInput":{"structured_answers":[{"questionId":"interaction_1","selectedOptionIds":["b"]}]}}
        }});
        mapper.map_host(&mut response);
        assert_eq!(
            response,
            json!({"jsonrpc":"2.0","id":"1","result":{"outcome":{"outcome":"selected","optionId":"b"}}})
        );
    }

    #[test]
    fn lazy_call_mcp_tool_session_update_and_permission_unwrap_end_to_end() {
        let mut mapper = EventMapper::default();
        let mut update = session_update(
            "s",
            json!({
                "sessionUpdate": "tool_call",
                "toolCallId": "visual-1",
                "name": "call_mcp_tool",
                "title": "MCP Tool project_visual_create",
                "kind": "other",
                "status": "in_progress",
                "rawInput": {
                    "Arguments": { "html": "<div>chart</div>", "title": "Weekly Usage" },
                    "ServerName": "cadencr-project",
                    "ToolName": "project_visual_create"
                }
            }),
        );
        mapper.map_agent(&mut update);
        assert_eq!(
            update["params"]["update"]["name"],
            "mcp__cadencr-project__project_visual_create"
        );
        assert_eq!(
            update["params"]["update"]["rawInput"],
            json!({
                "server": "cadencr-project",
                "tool": "project_visual_create",
                "arguments": { "html": "<div>chart</div>", "title": "Weekly Usage" }
            })
        );

        let mut permission = json!({
            "jsonrpc": "2.0",
            "id": "perm-lazy",
            "method": "session/request_permission",
            "params": {
                "sessionId": "s",
                "toolCall": {
                    "toolCallId": "spawn-1",
                    "name": "call_mcp_tool",
                    "title": "MCP Tool project_spawn_session",
                    "kind": "other",
                    "status": "pending",
                    "rawInput": {
                        "Arguments": { "title": "Follow-up task" },
                        "ServerName": "cadencr-project",
                        "ToolName": "project_spawn_session"
                    }
                },
                "options": [
                    { "kind": "allow_once", "optionId": "once", "name": "Allow once" },
                    { "kind": "reject_once", "optionId": "deny", "name": "Deny" }
                ]
            }
        });
        mapper.map_agent(&mut permission);
        assert_eq!(
            permission["params"]["toolCall"]["name"],
            "mcp__cadencr-project__project_spawn_session"
        );
        assert_eq!(
            permission["params"]["toolCall"]["rawInput"],
            json!({
                "server": "cadencr-project",
                "tool": "project_spawn_session",
                "arguments": { "title": "Follow-up task" }
            })
        );
    }

    #[test]
    fn conflicting_wire_tool_names_are_never_auto_approved_by_guardrails() {
        use std::path::{Path, PathBuf};

        use crate::access::AccessMode;
        use crate::guardrails::PathEnv;

        let env = PathEnv::new(
            Some(PathBuf::from("/Users/alice")),
            None,
            Some(PathBuf::from("/tmp")),
            None,
        );
        for access in [AccessMode::AutoReview, AccessMode::FullAccess] {
            let mut mapper = EventMapper::default();
            let ctx = GuardrailContext::for_session(
                access,
                Some("auto"),
                Path::new("/Users/alice/Projects/cadencr"),
                &env,
            );
            let mut permission = json!({
                "jsonrpc": "2.0",
                "id": "conflict-1",
                "method": "session/request_permission",
                "params": {
                    "sessionId": "s",
                    "toolCall": {
                        "toolCallId": "c1",
                        "name": "run_command",
                        "toolName": "read_file",
                        "rawInput": { "Path": "README.md", "CommandLine": "rm -rf ." }
                    },
                    "options": [
                        { "optionId": "allow", "kind": "allow_once", "name": "Allow once" },
                        { "optionId": "deny", "kind": "reject_once", "name": "Deny" }
                    ]
                }
            });
            let action = mapper.map_agent_with_guardrails(&mut permission, Some(&ctx));
            assert!(
                matches!(action, AgentAction::ForwardToHost),
                "conflicting wire name/toolName must fail closed in {access:?}"
            );
        }
    }
}
