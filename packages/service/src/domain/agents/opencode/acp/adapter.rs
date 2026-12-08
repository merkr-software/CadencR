use super::adapter_normalize::{normalize_edit_input, normalize_tool_name, opencode_mode};
use super::browser_trust::opencode_browser_trust;
use super::events_subagent_synthesis::{extract_subagent_body, synthesize_subagent_text_event};
use super::events_tool_call_question::{question_start_event, question_update_event};
use super::mcp_status::opencode_mcp_statuses;
use super::permission_reply::route_subagent_permission_reply;
use super::prompt_usage::prompt_response_usage;
use super::question_sidecar::QuestionSidecar;
use super::resolved_mcp::ResolvedMcpConfig;
use super::task_completion::TaskCompletion;
use super::tool_result_flatten::flatten_tool_result_content;
use super::upstream_workaround::{
    background_work_change, spawn_side_channel_listeners, PendingSubagentState,
    PendingSubagentTasks, PermissionRegistry, UsagePollWindow,
};
use crate::domain::agents::acp::runtime::events_stream_blocks::EventIndexer;
use crate::domain::agents::acp::runtime::provider_hooks::{
    AcpProviderHooks, PermissionFallbackOutcome,
};
use crate::domain::agents::adapter::{
    is_subagent_tool_name, RuntimeError, RuntimeEvent, RuntimeEventMetadata,
    RuntimeMcpServerStatus, RuntimePermissionDecision, RuntimePermissionMode,
    RuntimePermissionResponse, RuntimeSlashCommand, RuntimeUsage,
};
use crate::domain::agents::mcp_tool_names::McpToolNameResolver;
use crate::domain::agents::opencode::commands::LiveCommandCatalog;
use crate::domain::agents::opencode::questions::extract_question_answers;
use crate::domain::mcp::trusted::CadencrMcpTrust;
use async_trait::async_trait;
use opencode_sdk_rs::OpenCodeClient;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{mpsc, RwLock};
use tokio::task::JoinHandle;
pub struct OpenCodeAcpAdapter {
    question_sidecar: QuestionSidecar,
    /// Shared HTTP client (pooled) reused by sidecar + permission reply.
    http: OpenCodeClient,
    /// `directory` scope for workspace-routed calls; upstream's
    /// `WorkspaceRoutingMiddleware` uses it to keep list/reply on the same map.
    cwd: String,
    pending_subagent_calls: PendingSubagentTasks,
    permissions: PermissionRegistry,
    /// When the side channel polls root usage: around turns only.
    usage_window: Arc<UsagePollWindow>,
    live_commands: LiveCommandCatalog,
    mcp_tool_names: McpToolNameResolver,
    resolved_mcp: ResolvedMcpConfig,
    /// An auto-naming session: one short answer, so no side channel and no
    /// `opencode debug config` read for MCP statuses it never shows.
    naming: bool,
}
impl OpenCodeAcpAdapter {
    pub fn for_naming(mut self, naming: bool) -> Self {
        self.naming = naming;
        self
    }

    pub fn new(question_sidecar: QuestionSidecar, opencode_http_port: u16, cwd: &Path) -> Self {
        Self {
            question_sidecar,
            http: OpenCodeClient::new(opencode_http_port),
            cwd: cwd.to_string_lossy().into_owned(),
            pending_subagent_calls: Arc::new(StdMutex::new(PendingSubagentState::default())),
            permissions: Arc::new(RwLock::new(HashMap::new())),
            usage_window: Arc::default(),
            live_commands: LiveCommandCatalog::default(),
            mcp_tool_names: McpToolNameResolver::default(),
            resolved_mcp: ResolvedMcpConfig::default(),
            naming: false,
        }
    }
}
#[async_trait]
impl AcpProviderHooks for OpenCodeAcpAdapter {
    async fn run_user_shell_command(
        &self,
        session_id: &str,
        agent: &str,
        command: &str,
    ) -> Result<(), RuntimeError> {
        self.http
            .shell_command()
            .session_id(session_id)
            .agent(agent)
            .command(command)
            .directory(&self.cwd)
            .call()
            .await
            .map(|_| ())
            .map_err(|error| RuntimeError::new(format!("OpenCode shell command failed: {error}")))
    }

    fn normalize_tool_name(&self, raw: &str) -> String {
        normalize_tool_name(&self.mcp_tool_names, raw)
    }
    fn normalize_tool_input(&self, tool_name: &str, input: Value) -> Value {
        normalize_edit_input(tool_name, input)
    }
    fn flatten_tool_result_content(&self, blocks: &[Value]) -> Value {
        flatten_tool_result_content(blocks)
    }
    fn mode_for_permission_mode(&self, mode: RuntimePermissionMode) -> Option<String> {
        Some(opencode_mode(mode))
    }
    fn model_config_id(&self) -> Option<&str> {
        Some("model")
    }
    fn thinking_effort_config_id(&self) -> Option<String> {
        Some("effort".to_string())
    }
    fn default_mode_id(&self) -> Option<&'static str> {
        Some("build")
    }
    fn compact_prompt(&self) -> Option<String> {
        Some("/compact".to_string())
    }
    /// Every prompt passes here right before it is sent: the turn's usage
    /// starts moving.
    fn validate_prompt_blocks(&self, _blocks: &[Value]) -> Result<(), RuntimeError> {
        self.usage_window.extend_activity();
        Ok(())
    }
    /// Called once per settled prompt (and compaction): drain the usage poll.
    fn prompt_response_usage(&self, response: &Value) -> Option<RuntimeUsage> {
        self.usage_window.settle();
        prompt_response_usage(response)
    }
    async fn available_mcp_servers(
        &self,
        cwd: &Path,
        configured: Vec<RuntimeMcpServerStatus>,
    ) -> Vec<RuntimeMcpServerStatus> {
        if self.naming {
            return configured;
        }
        // The browser trust shares this read; a failed one falls back to
        // the config files or `opencode mcp list` for statuses.
        let listed = match self.resolved_mcp.servers(cwd).await {
            Ok(servers) => Ok(servers.as_ref().clone()),
            Err(_) => opencode_sdk_rs::list_mcp_servers_without_resolved_config(Some(cwd)).await,
        };
        opencode_mcp_statuses(listed.as_ref(), configured, &self.mcp_tool_names)
    }
    fn supports_durable_resume(&self) -> bool {
        true
    }
    async fn before_session_resume(
        &self,
        session_id: &str,
        cwd: &Path,
    ) -> Result<(), RuntimeError> {
        super::session_location::follow_session_to(&self.http, session_id, cwd).await
    }
    fn tool_call_start_override(
        &self,
        tool_call_id: &str,
        tool_name: &str,
        tool_input: &Value,
        metadata: &RuntimeEventMetadata,
        parent_tool_use_id: Option<&str>,
        indexer: &mut EventIndexer,
    ) -> Option<RuntimeEvent> {
        if tool_name != "AskUserQuestion" {
            return None;
        }
        question_start_event(
            tool_call_id,
            tool_input.clone(),
            metadata.clone(),
            parent_tool_use_id.map(ToOwned::to_owned),
            indexer,
        )
    }
    fn tool_call_update_override(
        &self,
        tool_call_id: &str,
        body: &Value,
        status: &str,
        metadata: &RuntimeEventMetadata,
        parent_tool_use_id: Option<&str>,
        indexer: &mut EventIndexer,
    ) -> Option<RuntimeEvent> {
        question_update_event(
            tool_call_id,
            body,
            status,
            metadata.clone(),
            parent_tool_use_id.map(ToOwned::to_owned),
            indexer,
        )
    }
    fn suppresses_raw_output(&self, tool_name: &str) -> bool {
        matches!(tool_name, "Task" | "Agent")
    }
    fn synthesize_tool_call_completion(
        &self,
        tool_call_id: &str,
        tool_name: &str,
        body: &Value,
        status: &str,
        metadata: &RuntimeEventMetadata,
        _indexer: &mut EventIndexer,
    ) -> Vec<RuntimeEvent> {
        if !is_subagent_tool_name(tool_name) {
            return Vec::new();
        }
        let body_text = (status == "completed")
            .then(|| extract_subagent_body(body))
            .flatten();
        let completion = TaskCompletion::read(tool_call_id, body, status, body_text.as_deref());
        if completion.background {
            self.with_pending(|pending| pending.mark_background(tool_call_id));
        }
        // A child the listener tails streams its own report (it polls again
        // before retiring it); the completion only stands in for one it
        // could not pair.
        let tailed = self
            .with_pending(|pending| pending.take_tailed(tool_call_id))
            .unwrap_or(false);
        let mut events: Vec<RuntimeEvent> = body_text
            .filter(|_| !tailed)
            .map(|text| synthesize_subagent_text_event(metadata, tool_call_id, &text))
            .into_iter()
            .collect();
        if !completion.update.patch.is_empty() {
            events.push(RuntimeEvent::subagent_signal(vec![completion.update]));
        }
        events.extend(background_work_change(&self.pending_subagent_calls));
        events
    }
    fn record_tool_call_start(&self, tool_call_id: &str, tool_name: &str) {
        self.usage_window.extend_activity();
        if is_subagent_tool_name(tool_name) {
            self.with_pending(|pending| pending.push_tool_call(tool_call_id.to_string()));
        }
    }

    fn observe_tool_call_update(&self, tool_call_id: &str, tool_name: &str, body: &Value) {
        self.usage_window.extend_activity();
        if !(tool_name.eq_ignore_ascii_case("task") || tool_name.eq_ignore_ascii_case("agent")) {
            return;
        }
        let background = task_input(body)
            .and_then(|input| input.get("background"))
            .and_then(Value::as_bool)
            == Some(true);
        let child_session_id = child_session_id_from_task_body(body);
        self.with_pending(|pending| {
            if background {
                pending.mark_background(tool_call_id);
            }
            if let Some(child_session_id) = child_session_id {
                pending.bind_child_session(child_session_id, tool_call_id);
            }
        });
    }
    fn start_side_channel(
        &self,
        session_id: &str,
        cwd: &Path,
        context_window: Option<u64>,
        browser_trust: CadencrMcpTrust,
        tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    ) -> Option<JoinHandle<()>> {
        if self.naming {
            return None;
        }
        Some(
            spawn_side_channel_listeners()
                .client(self.http.clone())
                .cwd(cwd.to_path_buf())
                .root_session_id(session_id.to_string())
                .maybe_context_window(context_window)
                .pending_tasks(Arc::clone(&self.pending_subagent_calls))
                .permissions(Arc::clone(&self.permissions))
                .browser_trust(browser_trust)
                .usage_window(Arc::clone(&self.usage_window))
                .runtime_tx(tx)
                .call(),
        )
    }
    /// `session/new` writes the session to OpenCode's database at once, so an
    /// unused prewarmed conversation would list as an empty "New session".
    async fn discard_unprompted_session(&self, session_id: &str) -> Result<(), RuntimeError> {
        let directory = Some(self.cwd.as_str());
        self.http
            .delete_session(session_id, directory)
            .await
            .map_err(|error| {
                RuntimeError::new(format!("OpenCode kept session {session_id}: {error}"))
            })
    }
    async fn cadencr_browser_trust(
        &self,
        cwd: &Path,
        injected: CadencrMcpTrust,
    ) -> CadencrMcpTrust {
        if !injected.is_trusted() {
            return injected;
        }
        opencode_browser_trust(injected, self.resolved_mcp.servers(cwd).await)
    }
    async fn record_available_commands(&self, cwd: &Path, commands: Vec<RuntimeSlashCommand>) {
        self.live_commands.record(cwd, commands).await;
    }
    async fn respond_permission_fallback(
        &self,
        response: RuntimePermissionResponse,
    ) -> Result<PermissionFallbackOutcome, RuntimeError> {
        // 1. Polled sub-agent permission? POSTs to OpenCode REST and
        //    returns a cache key so the runtime records the decision.
        if let Some(outcome) =
            route_subagent_permission_reply(&self.http, &self.cwd, &self.permissions, &response)
                .await?
        {
            return Ok(outcome);
        }

        // 2. AskUserQuestion (denial path).
        if matches!(response.decision, RuntimePermissionDecision::Deny) {
            self.question_sidecar
                .reject_tool_call(&response.request_id)
                .await?;
            return Ok(PermissionFallbackOutcome::Handled);
        }
        // 3. AskUserQuestion (answer path).
        if response.updated_input.is_none() && response.feedback.is_none() {
            return Ok(PermissionFallbackOutcome::NotHandled);
        }
        let answers = extract_question_answers(
            response.updated_input.as_ref(),
            response.feedback.as_deref(),
        );
        if answers.iter().all(Vec::is_empty) {
            return Ok(PermissionFallbackOutcome::NotHandled);
        }
        self.question_sidecar
            .reply_tool_call(&response.request_id, answers)
            .await?;
        Ok(PermissionFallbackOutcome::Handled)
    }
}

impl OpenCodeAcpAdapter {
    /// Run `apply` on the pending sub-agent state shared with the listener.
    fn with_pending<R>(&self, apply: impl FnOnce(&mut PendingSubagentState) -> R) -> Option<R> {
        match self.pending_subagent_calls.lock() {
            Ok(mut pending) => Some(apply(&mut pending)),
            Err(error) => {
                tracing::error!(%error, "OpenCode pending sub-agent state is poisoned");
                None
            }
        }
    }
}

fn task_input(body: &Value) -> Option<&Value> {
    body.get("rawInput").or_else(|| body.get("toolInput"))
}

/// Child session id carried on OpenCode Task tool updates/completions.
fn child_session_id_from_task_body(body: &Value) -> Option<&str> {
    task_input(body)
        .and_then(|input| {
            input
                .get("task_id")
                .or_else(|| input.get("sessionId"))
                .or_else(|| input.get("session_id"))
        })
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .or_else(|| {
            body.get("rawOutput")
                .and_then(|output| output.get("metadata"))
                .and_then(|metadata| metadata.get("sessionId"))
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
        })
}

#[cfg(test)]
mod tests {
    use super::OpenCodeAcpAdapter;
    use crate::domain::agents::acp::runtime::events_stream_blocks::EventIndexer;
    use crate::domain::agents::acp::runtime::provider_hooks::AcpProviderHooks;
    use crate::domain::agents::adapter::{
        RuntimeContentBlock, RuntimeEventMetadata, RuntimeMcpServerStatus, RuntimeSubagentStatus,
    };
    use serde_json::json;
    fn metadata() -> RuntimeEventMetadata {
        RuntimeEventMetadata {
            raw: json!({}),
            ..RuntimeEventMetadata::default()
        }
    }
    fn adapter() -> OpenCodeAcpAdapter {
        OpenCodeAcpAdapter::new(
            super::QuestionSidecar::new(0, std::path::Path::new("/tmp")),
            0,
            std::path::Path::new("/tmp"),
        )
    }
    #[tokio::test]
    async fn a_naming_session_skips_the_side_channel_and_the_config_read() {
        let adapter = adapter().for_naming(true);
        let (tx, _rx) = tokio::sync::mpsc::channel(1);
        assert!(adapter
            .start_side_channel(
                "ses",
                std::path::Path::new("/tmp"),
                None,
                crate::domain::mcp::trusted::CadencrMcpTrust::default(),
                tx,
            )
            .is_none());
        // The servers Cadencr configured, as given: no `opencode debug config`
        // read (which `/nonexistent` would fail) to merge in.
        let configured = vec![RuntimeMcpServerStatus {
            name: "cadencr-project".to_string(),
            status: "pending".to_string(),
        }];
        let statuses = adapter
            .available_mcp_servers(std::path::Path::new("/nonexistent"), configured)
            .await;
        let statuses: Vec<_> = statuses
            .iter()
            .map(|server| (server.name.as_str(), server.status.as_str()))
            .collect();
        assert_eq!(statuses, [("cadencr-project", "pending")]);
    }

    #[test]
    fn adapter_normalizes_lowercase_acp_tool_names() {
        let adapter = adapter();
        assert!(adapter.supports_durable_resume());
        assert_eq!(adapter.normalize_tool_name("write"), "Write");
        assert_eq!(adapter.normalize_tool_name("question"), "AskUserQuestion");
        adapter.mcp_tool_names.remember(&[RuntimeMcpServerStatus {
            name: "chrome-devtools".to_string(),
            status: "connected".to_string(),
        }]);
        assert_eq!(
            adapter.normalize_tool_name("chrome-devtools_take_screenshot"),
            "mcp__chrome-devtools__take_screenshot"
        );
        assert_eq!(
            adapter.normalize_tool_name("cadencr-browser_browser_open_url"),
            "mcp__cadencr-browser__browser_open_url"
        );
    }

    #[test]
    fn adapter_normalize_tool_input_renames_edit_keys() {
        let adapter = adapter();
        let value = adapter.normalize_tool_input(
            "Edit",
            json!({ "path": "/x", "oldText": "a", "newText": "b" }),
        );
        assert_eq!(value["file_path"], "/x");
        assert_eq!(value["old_string"], "a");
        assert_eq!(value["new_string"], "b");
    }
    #[test]
    fn tool_call_start_override_swallows_empty_question_payload() {
        let adapter = adapter();
        let mut idx = EventIndexer::default();
        let event = adapter.tool_call_start_override(
            "q-1",
            "AskUserQuestion",
            &json!({}),
            &metadata(),
            None,
            &mut idx,
        );
        assert!(event.is_none());
    }
    #[test]
    fn tool_call_update_override_emits_permission_event_with_real_payload() {
        let adapter = adapter();
        let mut idx = EventIndexer::default();
        let event = adapter
            .tool_call_update_override(
                "q-2",
                &json!({
                    "rawInput": {
                        "questions": [{ "question": "Pick", "options": [] }]
                    }
                }),
                "in_progress",
                &metadata(),
                None,
                &mut idx,
            )
            .expect("event");
        let raw = event.raw_json();
        assert_eq!(raw["type"], "acp_permission_request");
        assert_eq!(raw["tool_name"], "AskUserQuestion");
    }
    #[test]
    fn suppresses_raw_output_for_task_and_agent_only() {
        let adapter = adapter();
        assert!(adapter.suppresses_raw_output("Task"));
        assert!(adapter.suppresses_raw_output("Agent"));
        assert!(!adapter.suppresses_raw_output("Bash"));
        assert!(!adapter.suppresses_raw_output("Write"));
    }
    #[test]
    fn synthesize_tool_call_completion_emits_text_under_parent_for_task() {
        let body = json!({
            "toolCallId": "call_TASK_PARENT",
            "status": "completed",
            "rawOutput": {
                "output": "<task id=\"ses_child\" state=\"completed\">\n<task_result>\nfindings line 1\nfindings line 2\n</task_result>\n</task>",
                "metadata": { "sessionId": "ses_child" }
            }
        });
        let events = adapter().synthesize_tool_call_completion(
            "call_TASK_PARENT",
            "Task",
            &body,
            "completed",
            &metadata(),
            &mut EventIndexer::default(),
        );
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].parent_tool_use_id(), Some("call_TASK_PARENT"));
        let RuntimeContentBlock::Text { text } =
            &events[0].assistant_message().expect("assistant").content[0]
        else {
            panic!("expected text block");
        };
        assert_eq!(text, "findings line 1\nfindings line 2");
        assert!(events[1].is_subagent_signal_only());
        let update = &events[1].subagent_updates()[0];
        assert_eq!(update.tool_use_id, "call_TASK_PARENT");
        assert_eq!(update.patch.status, Some(RuntimeSubagentStatus::Completed));
        assert_eq!(update.patch.child_session_id.as_deref(), Some("ses_child"));
        assert_eq!(
            update.patch.result_summary.as_deref(),
            Some("findings line 1\nfindings line 2")
        );
    }

    #[test]
    fn a_report_the_listener_streams_is_not_repeated() {
        let adapter = adapter();
        adapter.with_pending(|pending| pending.mark_tailed("call_TASK_PARENT"));
        let body = json!({
            "status": "completed",
            "rawOutput": { "output": "<task_result>\nthe report\n</task_result>" }
        });
        let events = adapter.synthesize_tool_call_completion(
            "call_TASK_PARENT",
            "Task",
            &body,
            "completed",
            &metadata(),
            &mut EventIndexer::default(),
        );
        assert_eq!(events.len(), 1, "only the status update");
        assert!(events[0].is_subagent_signal_only());
        assert_eq!(
            events[0].subagent_updates()[0]
                .patch
                .result_summary
                .as_deref(),
            Some("the report")
        );
    }

    #[test]
    fn failed_task_reports_metadata_without_a_text_block() {
        let adapter = adapter();
        let events = adapter.synthesize_tool_call_completion(
            "call_FAILED",
            "Task",
            &json!({
                "toolCallId": "call_FAILED",
                "status": "failed",
                "content": [{ "type": "content", "content": { "type": "text", "text": "boom" } }],
                "rawOutput": { "error": "boom", "metadata": { "sessionId": "ses_failed" } }
            }),
            "failed",
            &metadata(),
            &mut EventIndexer::default(),
        );
        assert_eq!(events.len(), 1);
        assert!(events[0].is_subagent_signal_only());
        let patch = &events[0].subagent_updates()[0].patch;
        assert_eq!(patch.status, None);
        assert_eq!(patch.child_session_id.as_deref(), Some("ses_failed"));
    }

    #[test]
    fn background_task_is_marked_for_the_listener() {
        let adapter = adapter();
        adapter.observe_tool_call_update(
            "call_BG",
            "Task",
            &json!({ "rawInput": { "description": "d", "subagent_type": "general", "background": true } }),
        );
        assert!(adapter
            .pending_subagent_calls
            .lock()
            .unwrap()
            .is_background("call_BG"));
        assert!(!adapter
            .pending_subagent_calls
            .lock()
            .unwrap()
            .is_background("call_OTHER"));
    }
    #[test]
    fn background_launch_holds_the_runtime() {
        let adapter = adapter();
        let body = json!({ "rawOutput": {
            "output": "<task id=\"ses_bg\" state=\"running\"></task>",
            "metadata": { "sessionId": "ses_bg", "background": true },
        }});
        let events = adapter.synthesize_tool_call_completion(
            "call_BG",
            "Task",
            &body,
            "completed",
            &metadata(),
            &mut EventIndexer::default(),
        );
        let counts: Vec<_> = events
            .iter()
            .filter_map(super::RuntimeEvent::background_task_count)
            .collect();
        assert_eq!(counts, vec![1]);
    }
    #[test]
    fn synthesize_tool_call_completion_returns_empty_for_non_subagent_or_blank_body() {
        let adapter = adapter();
        let mut idx = EventIndexer::default();
        assert!(adapter
            .synthesize_tool_call_completion(
                "call_BASH",
                "Bash",
                &json!({ "rawOutput": { "output": "ls -la output" } }),
                "completed",
                &metadata(),
                &mut idx,
            )
            .is_empty());
        let blank = adapter.synthesize_tool_call_completion(
            "call_TASK",
            "Task",
            &json!({ "rawOutput": { "output": "" } }),
            "completed",
            &metadata(),
            &mut idx,
        );
        assert_eq!(blank.len(), 1, "no text block, only the completion signal");
        assert!(blank[0].is_subagent_signal_only());
    }
}
