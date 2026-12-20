use async_trait::async_trait;
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tokio::sync::mpsc;

use super::background_agents::{starts_shell_command, task_notice_signal};
use super::cli_processes::CliProcesses;
use super::prompt_receipts::{
    acknowledge_response_start_prompt_receipts, acknowledge_user_prompt_receipt,
    is_unmatched_replay_user_message, ClaudePromptReceipts,
};
use super::runtime_error::map_sdk_error;
use super::subagents::ClaudeSubagentState;
use crate::domain::agents::adapter::{
    AgentRuntimeSession, KnownSubagent, RuntimeError, RuntimeMcpServerConfig,
    RuntimeMcpServerStatus, RuntimeMessageRx, RuntimePermissionMode, RuntimePermissionUpdate,
    RuntimeToolBarrier, RuntimeToolPermissionHandler, RuntimeToolPermissionRequest,
    RuntimeToolPermissionResult, WithdrawnInputs,
};
use crate::domain::mcp::trusted::CadencrMcpTrust;

pub struct ClaudeCodeSession {
    pub(super) automatic_mcp: Arc<AtomicBool>,
    pub(super) query: claude_agent_sdk_rs::Query,
    pub(super) turn_control: std::sync::Arc<tokio::sync::Mutex<()>>,
    pub(super) prompt_receipts: std::sync::Arc<ClaudePromptReceipts>,
    /// Working directory the CLI runs in; custom agent definitions resolve
    /// from it.
    pub(super) cwd: std::path::PathBuf,
    /// Claude config dir of the session's profile; user-level agent
    /// definitions resolve from it.
    pub(super) config_dir: Option<std::path::PathBuf>,
    /// The profile catalog the runtime was spawned with: a live model switch
    /// hands the CLI the same id a spawn on that model would.
    pub(super) cli_models: super::cli_model::CliModelResolver,
    /// Sub-agents earlier runtimes launched, handed to the message pump.
    pub(super) known_subagents: Vec<KnownSubagent>,
    /// The message pump's output, where an escalated Stop reports itself.
    /// Weak, so the stream still ends when the pump does.
    pub(super) stop_escalation: Option<super::stop_escalation::RuntimeEventSender>,
    /// What the CLI starts, stopped once it is gone.
    pub(super) processes: CliProcesses,
    /// What the CLI's tools wait on (its `PreToolUse` hook), when it has one.
    pub(super) tool_barrier: Option<Arc<RuntimeToolBarrier>>,
}

impl ClaudeCodeSession {
    #[cfg(test)]
    pub(crate) fn from_query(query: claude_agent_sdk_rs::Query) -> Self {
        Self {
            query,
            automatic_mcp: Default::default(),
            turn_control: Default::default(),
            prompt_receipts: std::sync::Arc::new(ClaudePromptReceipts::default()),
            cwd: std::path::PathBuf::new(),
            config_dir: None,
            cli_models: Default::default(),
            known_subagents: Vec::new(),
            stop_escalation: None,
            processes: CliProcesses::untracked(),
            tool_barrier: None,
        }
    }
}

pub(super) struct ClaudeCanUseToolAdapter {
    pub(super) automatic_mcp: Arc<AtomicBool>,
    pub(super) inner: std::sync::Arc<dyn RuntimeToolPermissionHandler>,
    /// Cadencr verifies that the tool belongs to a server attached to this runtime. Claude Code gives `--mcp-config` precedence over a
    /// same-named project (`.mcp.json`) or user server, so the canonical tool name then reaches the attached server.
    pub(super) mcp_trust: CadencrMcpTrust,
}

impl ClaudeCanUseToolAdapter {
    pub(super) fn shared(
        inner: std::sync::Arc<dyn RuntimeToolPermissionHandler>,
        mcp_servers: Option<&std::collections::HashMap<String, RuntimeMcpServerConfig>>,
        automatic_mcp: Arc<AtomicBool>,
    ) -> std::sync::Arc<dyn claude_agent_sdk_rs::CanUseTool> {
        std::sync::Arc::new(Self {
            inner,
            automatic_mcp,
            mcp_trust: CadencrMcpTrust::injected_in(mcp_servers),
        })
    }
}

#[async_trait]
impl claude_agent_sdk_rs::CanUseTool for ClaudeCanUseToolAdapter {
    async fn can_use_tool(
        &self,
        request: claude_agent_sdk_rs::PermissionRequest,
    ) -> claude_agent_sdk_rs::PermissionResult {
        if self.mcp_trust.allows_in_mode(
            &request.tool_name,
            request.agent_id.is_none()
                && request.blocked_path.is_none()
                && request.decision_reason.is_none()
                && self.automatic_mcp.load(Ordering::Acquire),
        ) {
            return claude_agent_sdk_rs::PermissionResult::Allow {
                updated_input: request.input,
                updated_permissions: None,
                tool_use_id: Some(request.tool_use_id),
            };
        }
        let is_question = request.tool_name == "AskUserQuestion";
        let result = self
            .inner
            .can_use_tool(RuntimeToolPermissionRequest {
                tool_name: request.tool_name,
                tool_use_id: request.tool_use_id,
                permission_updates: request
                    .suggestions
                    .unwrap_or_default()
                    .into_iter()
                    .map(|update| RuntimePermissionUpdate { data: update.data })
                    .collect(),
                blocked_path: request.blocked_path,
                decision_reason: request.decision_reason,
                input: request.input,
            })
            .await;
        let result = if is_question {
            super::question_answers::normalize_result(result)
        } else {
            result
        };
        match result {
            RuntimeToolPermissionResult::Allow {
                updated_input,
                updated_permissions,
                tool_use_id,
            } => claude_agent_sdk_rs::PermissionResult::Allow {
                updated_input,
                updated_permissions: updated_permissions.map(|updates| {
                    updates
                        .into_iter()
                        .map(|update| claude_agent_sdk_rs::PermissionUpdate { data: update.data })
                        .collect()
                }),
                tool_use_id,
            },
            RuntimeToolPermissionResult::Deny {
                message,
                interrupt,
                tool_use_id,
            } => claude_agent_sdk_rs::PermissionResult::Deny {
                message,
                interrupt,
                tool_use_id,
            },
        }
    }
}

pub(super) fn map_permission_mode(
    mode: RuntimePermissionMode,
) -> claude_agent_sdk_rs::PermissionMode {
    match mode {
        RuntimePermissionMode::Default => claude_agent_sdk_rs::PermissionMode::Default,
        RuntimePermissionMode::AcceptEdits => claude_agent_sdk_rs::PermissionMode::AcceptEdits,
        RuntimePermissionMode::BypassPermissions => {
            claude_agent_sdk_rs::PermissionMode::BypassPermissions
        }
        RuntimePermissionMode::Plan => claude_agent_sdk_rs::PermissionMode::Plan,
        RuntimePermissionMode::Ask => claude_agent_sdk_rs::PermissionMode::Default,
        RuntimePermissionMode::Auto => claude_agent_sdk_rs::PermissionMode::Auto,
        RuntimePermissionMode::DontAsk => claude_agent_sdk_rs::PermissionMode::DontAsk,
        RuntimePermissionMode::OpenCodeAgent(_) => claude_agent_sdk_rs::PermissionMode::Default,
    }
}

#[async_trait]
impl AgentRuntimeSession for ClaudeCodeSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        let mut source_rx = self.query.take_message_rx();
        let (tx, rx) = mpsc::channel(64);
        self.stop_escalation = Some(tx.downgrade());
        let prompt_receipts = std::sync::Arc::clone(&self.prompt_receipts);
        let mut subagents = ClaudeSubagentState::new(
            &self.cwd,
            self.config_dir.as_deref(),
            std::mem::take(&mut self.known_subagents),
        );
        let processes = self.processes.clone();
        let mut recovery = super::stream_recovery::StreamRecovery::default();

        tokio::spawn(async move {
            'messages: while let Some(msg) = source_rx.recv().await {
                match msg {
                    Ok(sdk_msg) => {
                        let receipts = acknowledge_user_prompt_receipt(&sdk_msg, &prompt_receipts);
                        if !receipts.is_empty() {
                            // The message is only our own prompt echoed back.
                            for event in receipts {
                                if tx.send(Ok(event)).await.is_err() {
                                    break 'messages;
                                }
                            }
                            continue;
                        }
                        if let Some(notice) = task_notice_signal(&sdk_msg) {
                            if tx.send(Ok(notice)).await.is_err() {
                                break 'messages;
                            }
                        }
                        if is_unmatched_replay_user_message(&sdk_msg) {
                            continue;
                        }
                        let starts_shell = starts_shell_command(&sdk_msg);
                        let mapped = subagents.normalize(sdk_msg).await;
                        if starts_shell || mapped.background_task_count().is_some() {
                            processes.note_commands();
                        }
                        if let Some(recovered) = recovery.before(&mapped) {
                            if tx.send(Ok(recovered)).await.is_err() {
                                break 'messages;
                            }
                        }
                        for event in
                            acknowledge_response_start_prompt_receipts(&mapped, &prompt_receipts)
                        {
                            if tx.send(Ok(event)).await.is_err() {
                                break 'messages;
                            }
                        }
                        if tx.send(Ok(mapped)).await.is_err() {
                            break;
                        }
                    }
                    Err(error) => {
                        if tx.send(Err(map_sdk_error(error))).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });

        rx
    }

    fn seed_known_subagents(&mut self, known: Vec<KnownSubagent>) {
        self.known_subagents = known;
    }

    async fn session_id(&self) -> Option<String> {
        self.query.session_id().await
    }

    async fn available_mcp_servers(&self) -> Result<Vec<RuntimeMcpServerStatus>, RuntimeError> {
        Ok(self
            .query
            .available_mcp_servers()
            .await
            .map_err(map_sdk_error)?
            .into_iter()
            .map(|server| RuntimeMcpServerStatus {
                name: server.name,
                status: server.status,
            })
            .collect())
    }

    async fn refresh_mcp_servers(&self) -> Result<Vec<RuntimeMcpServerStatus>, RuntimeError> {
        Ok(self
            .query
            .refresh_mcp_server_status()
            .await
            .map_err(map_sdk_error)?
            .into_iter()
            .map(|server| RuntimeMcpServerStatus {
                name: server.name,
                status: server.status,
            })
            .collect())
    }

    async fn stream_input(&self, content: Value) -> Result<(), RuntimeError> {
        self.query
            .stream_input(content)
            .await
            .map_err(map_sdk_error)
    }

    async fn stream_input_with_client_message_id(
        &self,
        content: Value,
        client_message_id: Option<String>,
    ) -> Result<(), RuntimeError> {
        let Some(client_message_id) = client_message_id else {
            return self.stream_input(content).await;
        };

        let wire_uuid = self
            .prompt_receipts
            .enqueue(client_message_id.clone(), &content);
        let result = self
            .query
            .stream_input_with_uuid(content, Some(&wire_uuid))
            .await
            .map_err(map_sdk_error);
        if result.is_err() {
            self.prompt_receipts.discard(&client_message_id);
        }
        result
    }

    async fn turn_control_guard(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        Some(self.turn_control.clone().lock_owned().await)
    }

    async fn interrupt(&self) -> Result<(), RuntimeError> {
        super::stop_escalation::interrupt_or_terminate(
            &self.query,
            claude_agent_sdk_rs::InterruptTimeouts::default(),
            self.stop_escalation.as_ref(),
        )
        .await
    }

    /// A follow-up the CLI still queues would start a turn of its own once
    /// the stop ends this one: withdraw it by its CLI `uuid`. One the CLI has
    /// echoed (taken in) stays with the turn, as does one it no longer holds.
    async fn withdraw_pending_inputs(&self, client_message_ids: &[String]) -> WithdrawnInputs {
        let mut outcome = WithdrawnInputs::default();
        for client_message_id in client_message_ids {
            let Some(wire_uuid) = self.prompt_receipts.waiting_wire_uuid(client_message_id) else {
                continue;
            };
            match self.query.cancel_async_message(&wire_uuid).await {
                Ok(true) => {
                    self.prompt_receipts.discard(client_message_id);
                    outcome.withdrawn.push(client_message_id.clone());
                }
                Ok(false) => {}
                // Keep going: the others may still be withdrawn.
                Err(error) => outcome.error = Some(map_sdk_error(error)),
            }
        }
        outcome
    }

    async fn interrupt_before_sleep(&self) -> Result<(), RuntimeError> {
        super::stop_escalation::interrupt_or_terminate(
            &self.query,
            super::stop_escalation::SLEEP_TIMEOUTS,
            self.stop_escalation.as_ref(),
        )
        .await
    }

    async fn terminate_unresponsive_stop(&self, reason: String) -> bool {
        super::stop_escalation::terminate_with_reason(
            &self.query,
            reason,
            self.stop_escalation.as_ref(),
        )
        .await;
        true
    }

    async fn close(&mut self) -> Result<(), RuntimeError> {
        self.query.close().await;
        Ok(())
    }

    fn tool_barrier(&self) -> Option<Arc<RuntimeToolBarrier>> {
        self.tool_barrier.clone()
    }

    async fn set_model(&self, model: &str) -> Result<(), RuntimeError> {
        self.query
            .set_model(&self.cli_models.resolve(model))
            .await
            .map_err(map_sdk_error)
    }

    async fn set_permission_mode(&self, mode: RuntimePermissionMode) -> Result<(), RuntimeError> {
        let automatic = mode == RuntimePermissionMode::Auto;
        self.automatic_mcp.store(false, Ordering::Release);
        self.query
            .set_permission_mode(map_permission_mode(mode))
            .await
            .map_err(map_sdk_error)?;
        self.automatic_mcp.store(automatic, Ordering::Release);
        Ok(())
    }

    fn pid(&self) -> Option<u32> {
        self.query.pid()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        acknowledge_response_start_prompt_receipts, acknowledge_user_prompt_receipt,
        is_unmatched_replay_user_message, map_permission_mode,
    };
    use crate::domain::agents::adapter::{
        RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, RuntimePermissionMode,
        RuntimeStreamEvent,
    };
    use crate::domain::agents::claude_code::prompt_receipts::ClaudePromptReceipts;

    #[test]
    fn acknowledges_matching_plain_user_echo_as_prompt_receipt() {
        let receipts = ClaudePromptReceipts::default();
        receipts.enqueue("client-1".to_string(), &json!("And the lint please"));
        let msg = claude_agent_sdk_rs::SdkMessage::User {
            uuid: None,
            session_id: "session-1".to_string(),
            message: json!({
                "role": "user",
                "content": "And the lint please"
            }),
            parent_tool_use_id: None,
            is_synthetic: None,
            tool_use_result: None,
            is_replay: None,
        };

        let events = acknowledge_user_prompt_receipt(&msg, &receipts);

        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].prompt_received_client_message_id(),
            Some("client-1")
        );
        assert!(!is_unmatched_replay_user_message(&msg));
    }

    fn user_message(
        content: serde_json::Value,
        parent_tool_use_id: Option<&str>,
        is_synthetic: Option<bool>,
    ) -> claude_agent_sdk_rs::SdkMessage {
        claude_agent_sdk_rs::SdkMessage::User {
            uuid: None,
            session_id: "session-1".to_string(),
            message: json!({ "role": "user", "content": content }),
            parent_tool_use_id: parent_tool_use_id.map(ToOwned::to_owned),
            is_synthetic,
            tool_use_result: None,
            is_replay: None,
        }
    }

    #[test]
    fn steer_never_swallows_tool_results_or_sub_agent_messages() {
        let receipts = ClaudePromptReceipts::default();
        receipts.enqueue("steer".to_string(), &json!("go"));

        let tool_result = user_message(
            json!([{ "type": "tool_result", "tool_use_id": "toolu_1", "content": "good" }]),
            None,
            None,
        );
        assert!(acknowledge_user_prompt_receipt(&tool_result, &receipts).is_empty());
        assert!(!is_unmatched_replay_user_message(&tool_result));

        let sub_agent = user_message(json!("go"), Some("toolu_task"), None);
        assert!(acknowledge_user_prompt_receipt(&sub_agent, &receipts).is_empty());
        let synthetic = user_message(json!("go"), None, Some(true));
        assert!(acknowledge_user_prompt_receipt(&synthetic, &receipts).is_empty());
        let mut with_result = user_message(json!("go"), None, None);
        if let claude_agent_sdk_rs::SdkMessage::User {
            tool_use_result, ..
        } = &mut with_result
        {
            *tool_use_result = Some(json!({ "stdout": "go" }));
        }
        assert!(acknowledge_user_prompt_receipt(&with_result, &receipts).is_empty());

        let echo = user_message(json!("go"), None, None);
        assert_eq!(acknowledge_user_prompt_receipt(&echo, &receipts).len(), 1);
    }

    #[test]
    fn suppresses_unmatched_explicit_replay_user_echo() {
        let msg = claude_agent_sdk_rs::SdkMessage::User {
            uuid: None,
            session_id: "session-1".to_string(),
            message: json!({
                "role": "user",
                "content": "something else"
            }),
            parent_tool_use_id: None,
            is_synthetic: None,
            tool_use_result: None,
            is_replay: Some(true),
        };

        assert!(is_unmatched_replay_user_message(&msg));
    }

    #[test]
    fn acknowledges_pending_prompts_when_claude_starts_next_response() {
        let receipts = ClaudePromptReceipts::default();
        receipts.enqueue("client-1".to_string(), &json!("And the ts-check"));
        receipts.enqueue("client-2".to_string(), &json!("Resume please"));
        let msg = claude_agent_sdk_rs::SdkMessage::StreamEvent {
            uuid: "u1".to_string(),
            session_id: "session-1".to_string(),
            parent_tool_use_id: None,
            event: claude_agent_sdk_rs::StreamEventData::MessageStart {
                message: claude_agent_sdk_rs::messages::MessageStartBody {
                    id: "msg-1".to_string(),
                    model: "claude-sonnet-4-20250514".to_string(),
                    usage: None,
                    msg_type: Some("message".to_string()),
                },
            },
        };

        let event = crate::domain::agents::claude_code::events::normalize_event(msg);
        let events = acknowledge_response_start_prompt_receipts(&event, &receipts);

        let ids: Vec<_> = events
            .iter()
            .filter_map(|event| event.prompt_received_client_message_id())
            .collect();
        assert_eq!(ids, vec!["client-1", "client-2"]);
        assert!(acknowledge_response_start_prompt_receipts(&event, &receipts).is_empty());
    }

    #[test]
    fn keeps_pending_prompts_unacknowledged_at_turn_end() {
        // A normal Result (including compaction) only closes the current turn.
        // Queued steering input is not received by the agent until its replay
        // or the next response starts.
        let receipts = ClaudePromptReceipts::default();
        receipts.enqueue("client-1".to_string(), &json!("queued during compaction"));
        let event = RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result);
        let events = acknowledge_response_start_prompt_receipts(&event, &receipts);

        assert!(events.is_empty());

        let response = RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::StreamEvent {
                event: RuntimeStreamEvent::MessageStart {
                    model: Some("claude-opus".to_string()),
                    input_tokens: None,
                },
                parent_tool_use_id: None,
            },
        );
        let received = acknowledge_response_start_prompt_receipts(&response, &receipts);
        assert_eq!(
            received[0].prompt_received_client_message_id(),
            Some("client-1")
        );
    }

    #[test]
    fn map_permission_mode_covers_all_variants() {
        assert_eq!(
            map_permission_mode(RuntimePermissionMode::Default),
            claude_agent_sdk_rs::PermissionMode::Default
        );
        assert_eq!(
            map_permission_mode(RuntimePermissionMode::AcceptEdits),
            claude_agent_sdk_rs::PermissionMode::AcceptEdits
        );
        assert_eq!(
            map_permission_mode(RuntimePermissionMode::BypassPermissions),
            claude_agent_sdk_rs::PermissionMode::BypassPermissions
        );
        assert_eq!(
            map_permission_mode(RuntimePermissionMode::Plan),
            claude_agent_sdk_rs::PermissionMode::Plan
        );
        assert_eq!(
            map_permission_mode(RuntimePermissionMode::Auto),
            claude_agent_sdk_rs::PermissionMode::Auto
        );
        assert_eq!(
            map_permission_mode(RuntimePermissionMode::DontAsk),
            claude_agent_sdk_rs::PermissionMode::DontAsk
        );
    }
    struct EchoPermission;
    #[async_trait::async_trait]
    impl crate::domain::agents::adapter::RuntimeToolPermissionHandler for EchoPermission {
        async fn can_use_tool(
            &self,
            request: crate::domain::agents::adapter::RuntimeToolPermissionRequest,
        ) -> crate::domain::agents::adapter::RuntimeToolPermissionResult {
            crate::domain::agents::adapter::RuntimeToolPermissionResult::Allow {
                updated_input: request.input,
                updated_permissions: None,
                tool_use_id: Some(request.tool_use_id),
            }
        }
    }

    #[tokio::test]
    async fn sdk_callback_normalizes_only_question_answers_at_provider_boundary() {
        let adapter = super::ClaudeCanUseToolAdapter {
            inner: std::sync::Arc::new(EchoPermission),
            mcp_trust: Default::default(),
            automatic_mcp: Default::default(),
        };
        for (tool_name, expected_answers) in [
            ("AskUserQuestion", json!({"Color?": "Blue, Green"})),
            ("AnotherTool", json!([["Blue", "Green"]])),
        ] {
            let result = claude_agent_sdk_rs::CanUseTool::can_use_tool(&adapter, claude_agent_sdk_rs::PermissionRequest {
                tool_name: tool_name.into(), input: json!({"questions":[{"question":"Color?"}],"answers":[["Blue","Green"]]}),
                tool_use_id: "tool-1".into(), agent_id: None, suggestions: None, blocked_path: None, decision_reason: None,
            }).await;
            let claude_agent_sdk_rs::PermissionResult::Allow {
                updated_input,
                tool_use_id,
                ..
            } = result
            else {
                panic!("accepted")
            };
            assert_eq!(updated_input["answers"], expected_answers);
            assert_eq!(tool_use_id.as_deref(), Some("tool-1"));
        }
    }

    struct DenyPermission;

    #[async_trait::async_trait]
    impl crate::domain::agents::adapter::RuntimeToolPermissionHandler for DenyPermission {
        async fn can_use_tool(
            &self,
            request: crate::domain::agents::adapter::RuntimeToolPermissionRequest,
        ) -> crate::domain::agents::adapter::RuntimeToolPermissionResult {
            crate::domain::agents::adapter::RuntimeToolPermissionResult::Deny {
                message: "asked the user".into(),
                interrupt: None,
                tool_use_id: Some(request.tool_use_id),
            }
        }
    }

    async fn browser_tool_decision(
        mcp_servers: Option<
            &std::collections::HashMap<
                String,
                crate::domain::agents::adapter::RuntimeMcpServerConfig,
            >,
        >,
    ) -> claude_agent_sdk_rs::PermissionResult {
        let adapter = super::ClaudeCanUseToolAdapter::shared(
            std::sync::Arc::new(DenyPermission),
            mcp_servers,
            Default::default(),
        );
        adapter
            .can_use_tool(claude_agent_sdk_rs::PermissionRequest {
                tool_name: "mcp__cadencr-browser__browser_open_url".into(),
                input: json!({ "url": "http://localhost:1420" }),
                tool_use_id: "tool-browser".into(),
                agent_id: None,
                suggestions: None,
                blocked_path: None,
                decision_reason: None,
            })
            .await
    }

    #[tokio::test]
    async fn auto_mode_change_controls_project_approvals_in_the_same_callback() {
        let injected = crate::domain::mcp::trusted::test_support::injected_servers(&["project"]);
        let automatic = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let callback = super::ClaudeCanUseToolAdapter::shared(
            std::sync::Arc::new(DenyPermission),
            Some(&injected),
            automatic.clone(),
        );
        for (enabled, tool, child, blocked, reason, allowed) in [
            (false, "project_list_sessions", None, None, None, false),
            (true, "project_list_sessions", None, None, None, true),
            (
                true,
                "project_list_sessions",
                Some("child"),
                None,
                None,
                false,
            ),
            (
                true,
                "project_list_sessions",
                None,
                Some("/protected"),
                None,
                false,
            ),
            (
                true,
                "project_list_sessions",
                None,
                None,
                Some("review"),
                false,
            ),
            (true, "project_respond_gate", None, None, None, false),
            (false, "project_list_sessions", None, None, None, false),
        ] {
            automatic.store(enabled, std::sync::atomic::Ordering::Release);
            let result = callback
                .can_use_tool(claude_agent_sdk_rs::PermissionRequest {
                    tool_name: format!("mcp__cadencr-project__{tool}"),
                    input: json!({}),
                    tool_use_id: "call".into(),
                    agent_id: child.map(str::to_owned),
                    suggestions: None,
                    blocked_path: blocked.map(str::to_owned),
                    decision_reason: reason.map(str::to_owned),
                })
                .await;
            assert_eq!(
                matches!(
                    result,
                    claude_agent_sdk_rs::PermissionResult::Allow {
                        updated_permissions: None,
                        ..
                    }
                ),
                allowed
            );
        }
    }

    #[tokio::test]
    async fn browser_tools_skip_the_prompt_only_when_cadencr_attached_its_server() {
        let injected = crate::domain::mcp::trusted::test_support::injected_browser_servers();
        assert!(matches!(
            browser_tool_decision(Some(&injected)).await,
            claude_agent_sdk_rs::PermissionResult::Allow { .. }
        ));
        // A `cadencr-browser` from `.mcp.json` or the user's config, while
        // Cadencr's browser MCP is off, goes through the normal prompt.
        assert!(matches!(
            browser_tool_decision(None).await,
            claude_agent_sdk_rs::PermissionResult::Deny { .. }
        ));
    }
}
