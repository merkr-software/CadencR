use cadencr_agent_api::discard::IgnoreClosed;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use codex_app_server_sdk_rs::{AppServerEvent, AppServerEventReceiver, CodexAppServerClient};
use tokio::sync::{mpsc, Mutex, RwLock};

use super::async_questions::{request_id as async_question_id, PendingAsyncQuestions};
use super::event_lifecycle::SessionLifecycle;
use super::event_state::IndexState;
use super::event_subagent_recovery::recover_interacted_routes;
use super::event_system::request_key;
use super::event_turn_state::{update_turn_state, RootTurnTracker};
use super::events::{notification_events, rerouted_model};
use super::goal::{turn_chain::TurnChain, GoalTracker};
use super::permissions::PendingCodexRequest;
use super::prompt_receipts::PendingPromptReceipts;
use super::prompt_suggestion::PromptSuggestions;
use crate::host::McpApproval;
use cadencr_agent_api::adapter::{stall_check_interval, KnownSubagent, RuntimeError, RuntimeEvent};

mod background_terminals;
mod command_output;
mod liveness;
mod server_requests;
mod suggestion;

use command_output::enrich_command_output;
use liveness::TurnStall;

#[bon::builder]
pub(super) fn spawn_event_loop(
    client: CodexAppServerClient,
    source_rx: AppServerEventReceiver,
    tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    pending_requests: Arc<Mutex<HashMap<String, PendingCodexRequest>>>,
    async_questions: Arc<Mutex<PendingAsyncQuestions>>,
    pending_prompt_receipts: Arc<PendingPromptReceipts>,
    turns: RootTurnTracker,
    model: Arc<RwLock<Option<String>>>,
    closing: Arc<AtomicBool>,
    compaction: Arc<super::session::compaction::CompactionState>,
    goal: Arc<GoalTracker>,
    /// Sub-agents earlier runtimes spawned: a rehydrated child keeps its carrier.
    known_subagents: Vec<KnownSubagent>,
    automatic_mcp: Arc<Mutex<super::trusted_mcp::McpApprovalTurn>>,
    mcp_trust: McpApproval,
    /// Values masked in the app-server's stderr when its death is reported.
    stderr_secrets: Vec<String>,
    suggestions: Arc<PromptSuggestions>,
) {
    let event_loop = EventLoop {
        client,
        tx,
        pending_requests,
        async_questions,
        pending_prompt_receipts,
        turns,
        model,
        closing,
        compaction,
        goal,
        mcp_trust,
        automatic_mcp,
        stderr_secrets,
        suggestions,
    };
    tokio::spawn(async move { event_loop.run(source_rx, known_subagents).await });
}

struct EventLoop {
    client: CodexAppServerClient,
    tx: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    pending_requests: Arc<Mutex<HashMap<String, PendingCodexRequest>>>,
    async_questions: Arc<Mutex<PendingAsyncQuestions>>,
    pending_prompt_receipts: Arc<PendingPromptReceipts>,
    turns: RootTurnTracker,
    model: Arc<RwLock<Option<String>>>,
    closing: Arc<AtomicBool>,
    compaction: Arc<super::session::compaction::CompactionState>,
    goal: Arc<GoalTracker>,
    automatic_mcp: Arc<Mutex<super::trusted_mcp::McpApprovalTurn>>,
    mcp_trust: McpApproval,
    stderr_secrets: Vec<String>,
    suggestions: Arc<PromptSuggestions>,
}

struct NotificationState {
    index_state: IndexState,
    lifecycle: SessionLifecycle,
    terminals: background_terminals::BackgroundTerminals,
    stall: TurnStall,
    chain: TurnChain,
}

impl EventLoop {
    async fn run(&self, mut source: AppServerEventReceiver, known_subagents: Vec<KnownSubagent>) {
        let mut index_state = IndexState::for_root_thread(&self.turns.root_thread_id);
        index_state.seed_known_subagents(known_subagents);
        let mut state = NotificationState {
            index_state,
            lifecycle: SessionLifecycle::default(),
            terminals: Default::default(),
            stall: TurnStall::new(&self.turns.root_thread_id),
            chain: TurnChain::default(),
        };
        let mut stall_check = stall_check_interval();
        loop {
            let refresh = state.terminals.next_refresh();
            let chain_end = state.chain.deadline();
            let received = tokio::select! {
                received = source.recv() => received,
                () = tokio::time::sleep_until(refresh.unwrap_or_else(tokio::time::Instant::now)),
                    if refresh.is_some() =>
                {
                    let events = self.refresh_background_terminals(&mut state).await;
                    if !self.send_all(events).await {
                        return;
                    }
                    continue;
                }
                () = tokio::time::sleep_until(chain_end.unwrap_or_else(tokio::time::Instant::now)),
                    if chain_end.is_some() =>
                {
                    if !self.send_all(state.chain.end()).await {
                        return;
                    }
                    continue;
                }
                _ = stall_check.tick(), if state.stall.is_armed() => {
                    if !self.check_stall(&mut state).await {
                        return;
                    }
                    continue;
                }
            };
            if !self.send_all(state.stall.activity()).await {
                return;
            }
            let keep_going = match received {
                Some(AppServerEvent::Notification { method, params }) => {
                    self.notification_then_suggestion(method, params, &mut state)
                        .await
                }
                Some(AppServerEvent::ServerRequest { id, method, params }) => {
                    self.server_request(id, &method, params).await
                }
                ended => {
                    self.stream_ended(ended, state.chain.end(), &mut source)
                        .await;
                    false
                }
            };
            if !keep_going {
                return;
            }
        }
    }

    /// A periodic check while a root turn runs.
    async fn check_stall(&self, state: &mut NotificationState) -> bool {
        let waiting_on_user = !self.pending_requests.lock().await.is_empty();
        self.send_all(state.stall.check(waiting_on_user)).await
    }

    /// The app-server's stream ended (`ended` says how; `None` when it
    /// closed without a word). Reported unless Cadencr closed it on purpose,
    /// after the turn's end if that one was still held.
    async fn stream_ended(
        &self,
        ended: Option<AppServerEvent>,
        turn_end: Option<RuntimeEvent>,
        source: &mut AppServerEventReceiver,
    ) {
        if matches!(ended, Some(AppServerEvent::TransportError { .. })) {
            self.pending_prompt_receipts.clear();
        }
        if self.closing.load(Ordering::SeqCst) || !self.send_all(turn_end).await {
            return;
        }
        let error = match ended {
            Some(AppServerEvent::TransportError { message }) => {
                tracing::warn!(%message, "Codex app-server transport failed");
                let message = format!("Codex app-server transport failed: {message}");
                liveness::stream_broke(source, &self.client, &self.stderr_secrets, message).await
            }
            Some(AppServerEvent::ProcessExited { status, signal }) => {
                tracing::warn!(?status, ?signal, "Codex app-server exited");
                liveness::process_ended(&self.client, &self.stderr_secrets, status, signal)
            }
            _ => RuntimeError::new("Codex app-server event stream closed"),
        };
        // Waiting for the exit gave a close the time to start.
        if !self.closing.load(Ordering::SeqCst) {
            self.tx.send(Err(error)).await.ignore_closed();
        }
    }

    async fn observe_approval_turn(&self, method: &str, params: &serde_json::Value) {
        if params["threadId"] == self.turns.root_thread_id.as_str() {
            let turn = params
                .pointer("/turn/id")
                .and_then(serde_json::Value::as_str);
            match (method, turn) {
                ("turn/started", Some(id)) => self.automatic_mcp.lock().await.started(id),
                ("turn/completed", id) => self.automatic_mcp.lock().await.completed(id),
                _ => {}
            }
        }
    }

    async fn notification(
        &self,
        method: String,
        mut params: serde_json::Value,
        state: &mut NotificationState,
    ) -> bool {
        if super::event_turn_state::belongs_to_root_thread(&params, &self.turns.root_thread_id) {
            self.compaction.observe(&method, &params);
        }
        if let Some(event) = self
            .goal
            .observe(&method, &params, &self.turns.root_thread_id)
        {
            let ended = (!self.goal.is_active())
                .then(|| state.chain.end())
                .flatten();
            return self.send_all([event].into_iter().chain(ended)).await;
        }
        self.observe_approval_turn(&method, &params).await;
        // Codex multiplexes every thread (root + each sub-agent) onto one
        // stream; item caches are kept per thread so a root turn/started
        // never clobbers a sub-agent the lifecycle still counts as live.
        state.index_state.enter_notification(&params);
        if method == "turn/started" {
            let thread = params["threadId"].as_str().unwrap_or_default();
            let live = &state.lifecycle.children;
            state
                .index_state
                .observe_turn_started(thread, |child| live.contains_key(child));
        }
        self.track(&method, &params).await;
        state.stall.observe(&method, &params);
        if matches!(
            method.as_str(),
            "item/commandExecution/outputDelta" | "command/exec/outputDelta" | "item/completed"
        ) {
            enrich_command_output(
                &method,
                &mut params,
                state.index_state.command_outputs_mut(),
            );
        }
        let receipts = self.prompt_receipts(&method, &params);
        if !self.send_all(receipts).await {
            return false;
        }
        // A reroute of the root turn moves the model the rest of it runs on.
        if method == "model/rerouted" && params["threadId"] == self.turns.root_thread_id.as_str() {
            if let Some(model) = rerouted_model(&params) {
                *self.model.write().await = Some(model.to_string());
            }
        }
        let current_model = self.model.read().await.clone();
        let lifecycle_params = matches!(
            method.as_str(),
            "turn/started"
                | "turn/completed"
                | "thread/started"
                | "thread/closed"
                | "thread/status/changed"
        )
        .then(|| params.clone())
        .or_else(|| {
            (matches!(method.as_str(), "item/started" | "item/completed")
                && params["item"]["type"] == "subAgentActivity")
                .then(|| params.clone())
        });
        let recovery = recover_interacted_routes(
            &self.client,
            &method,
            &params,
            &self.turns.root_thread_id,
            &mut state.index_state,
            &mut state.lifecycle,
        );
        let mut events = recovery.await;
        state.terminals.observe(&method, &params);
        let completed_turn_thread = (method == "turn/completed")
            .then(|| params["threadId"].as_str().map(ToOwned::to_owned))
            .flatten();
        events.extend(notification_events(
            &method,
            params,
            current_model.as_deref(),
            &mut state.index_state,
        ));
        if let Some(params) = lifecycle_params {
            state.lifecycle.apply(
                &method,
                &params,
                &self.turns.root_thread_id,
                &state.index_state,
                &mut events,
            );
            state
                .chain
                .follow(&method, &params, self.goal.is_active(), &mut events);
            self.turns
                .child_turn_ids
                .write()
                .await
                .clone_from(&state.lifecycle.children);
        }
        state.chain.separate(&mut events);
        // Before the turn's `Result`: the reader may retire an unviewed
        // runtime as soon as it sees it, before any listing is answered.
        if let Some(thread) = completed_turn_thread.as_deref() {
            let hold = state
                .terminals
                .hold_provisionally(thread, tokio::time::Instant::now());
            if !self.send_all(hold).await {
                return false;
            }
        }
        for event in events {
            if async_question_id(&event).is_some()
                && !self.async_questions.lock().await.enqueue(&event)
            {
                continue;
            }
            if self.tx.send(Ok(event)).await.is_err() {
                return false;
            }
        }
        let terminals = self
            .observe_background_terminals(completed_turn_thread.as_deref(), state)
            .await;
        self.send_all(terminals).await
    }

    fn prompt_receipts(&self, method: &str, params: &serde_json::Value) -> Vec<RuntimeEvent> {
        let (pending, root) = (&self.pending_prompt_receipts, &self.turns.root_thread_id);
        let read = pending.acknowledge_completed_user_message(method, params, root);
        let dropped = pending.drop_after_interrupted_turn(method, params, root);
        read.into_iter().chain(dropped).collect()
    }

    async fn send_all(&self, events: impl IntoIterator<Item = RuntimeEvent>) -> bool {
        for event in events {
            if self.tx.send(Ok(event)).await.is_err() {
                return false;
            }
        }
        true
    }
}

impl EventLoop {
    /// The state every notification updates before its events are built:
    /// turn ids, the commands each turn started, resolved requests.
    async fn track(&self, method: &str, params: &serde_json::Value) {
        update_turn_state(
            method,
            params,
            &self.turns.active_turn_id,
            &self.turns.last_root_turn_id,
            &self.turns.root_thread_id,
        )
        .await;
        self.turns
            .commands
            .lock()
            .expect("turn commands lock")
            .observe(method, params);
        clear_resolved_request(method, params, &self.pending_requests).await;
    }
}

async fn clear_resolved_request(
    method: &str,
    params: &serde_json::Value,
    pending_requests: &Arc<Mutex<HashMap<String, PendingCodexRequest>>>,
) {
    if method != "serverRequest/resolved" {
        return;
    }
    if let Some(request_id) = params.get("requestId") {
        pending_requests
            .lock()
            .await
            .remove(&request_key(request_id));
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;

    use serde_json::json;
    use tokio::sync::Mutex;

    use super::super::event_system::request_key;
    use super::super::permissions::PendingCodexRequest;
    use super::super::server_request_method::CodexServerRequestMethod;
    use super::clear_resolved_request;

    #[tokio::test]
    async fn server_request_resolved_clears_matching_pending_request() {
        let request_id = json!("approval_1");
        let pending = Arc::new(Mutex::new(HashMap::from([(
            request_key(&request_id),
            PendingCodexRequest {
                id: request_id.clone(),
                method: CodexServerRequestMethod::CommandExecutionApproval,
                params: json!({}),
            },
        )])));

        clear_resolved_request(
            "serverRequest/resolved",
            &json!({ "requestId": request_id }),
            &pending,
        )
        .await;

        assert!(pending.lock().await.is_empty());
    }
}
