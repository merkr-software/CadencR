use std::sync::{Arc, Weak};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;
use tokio::sync::{mpsc, RwLock};

/// How long a cooperative Stop may wait for the provider to settle before the
/// runtime is forcefully terminated. Shared by ACP cancel escalation and the
/// service-level Stop watchdog so they stay aligned.
pub const STOP_ESCALATION_GRACE: Duration = Duration::from_secs(15);

use super::config::{RuntimeAccessMode, RuntimeMcpServerStatus, RuntimePermissionMode};
use super::error::RuntimeError;
use super::event_types::RuntimeEvent;
use super::permission::{RuntimePermissionResponse, RuntimePermissionResponseKind};
use super::session_config::{RuntimeSessionConfigSnapshot, RuntimeSessionConfigValue};

pub type RuntimeMessageRx = mpsc::Receiver<Result<RuntimeEvent, RuntimeError>>;
pub type RuntimeSessionHandle = Arc<RwLock<Box<dyn AgentRuntimeSession>>>;
pub type RuntimeSessionWeakHandle = Weak<RwLock<Box<dyn AgentRuntimeSession>>>;

/// What [`AgentRuntimeSession::withdraw_pending_inputs`] withdrew.
#[derive(Debug, Default)]
pub struct WithdrawnInputs {
    pub withdrawn: Vec<String>,
    /// Why it could not withdraw the rest; those in `withdrawn` are gone anyway.
    pub error: Option<RuntimeError>,
}

#[async_trait]
pub trait AgentRuntimeSession: Send + Sync {
    fn take_message_rx(&mut self) -> RuntimeMessageRx;
    /// Controls bound to this process at spawn. None keeps the provider's fixed policy.
    fn session_capabilities(&self) -> Option<&super::RuntimeCapabilities> {
        None
    }
    /// Whether this session negotiated concurrent ACP prompts acknowledged at submission position.
    /// Other runtimes keep their adapter's receipt policy.
    fn negotiated_prompt_steering(&self) -> Option<bool> {
        self.session_capabilities()
            .map(|caps| caps.receipts.at_submission())
    }
    /// Controls at the last accepted turn, for providers that resolve settings inside their runtime.
    async fn delivered_turn_config(&self) -> Option<super::config::RuntimeEffectiveConfig> {
        None
    }
    /// Sub-agents earlier runtimes of the conversation launched. Called at
    /// most once, before `take_message_rx`, so a provider that can resume one of them
    /// reports the resumed run under its carrier. Ignored by runtimes that
    /// cannot resume a sub-agent they did not launch.
    fn seed_known_subagents(&mut self, _known: Vec<super::subagent::KnownSubagent>) {}
    fn context_window(&self) -> Option<u64> {
        None
    }
    fn runtime_control_endpoint(&self) -> Option<String> {
        None
    }
    async fn session_id(&self) -> Option<String>;
    /// Whether this exact live runtime negotiated durable resume support.
    /// Native runtimes default to persistable; ACP runtimes override this with
    /// the capability negotiated by their per-session provider hooks.
    fn allows_resume_persistence(&self) -> bool {
        true
    }
    async fn available_mcp_servers(&self) -> Result<Vec<RuntimeMcpServerStatus>, RuntimeError> {
        Ok(Vec::new())
    }
    /// MCP snapshot for a viewer joining a live runtime. Implementations must
    /// read local state only and return `None` when the runtime is closing.
    async fn cached_mcp_servers(&self) -> Option<Vec<RuntimeMcpServerStatus>> {
        None
    }
    async fn refresh_mcp_servers(&self) -> Result<Vec<RuntimeMcpServerStatus>, RuntimeError> {
        self.available_mcp_servers().await
    }
    /// The final catalog for a runtime with host-observed MCP connections.
    /// Providers without host-observed connections have no terminal update.
    async fn ended_mcp_servers(&self) -> Option<Vec<RuntimeMcpServerStatus>> {
        None
    }
    async fn stream_input(&self, content: Value) -> Result<(), RuntimeError>;
    /// Hand the first prompt to a runtime started idle (see
    /// `AgentRuntimeAdapter::prewarm`), returning once it is on its way, as
    /// `spawn` with that prompt would: the turn runs on. An `Err` means the
    /// runtime cannot take it (its process is gone), so the caller spawns anew.
    async fn start_first_prompt(&self, content: Value) -> Result<(), RuntimeError> {
        self.stream_input(content).await
    }
    /// The live runtime is temporarily unable to accept steering input.
    /// The host keeps user prompts in its durable queue until the turn ends.
    fn requires_prompt_queue(&self) -> bool {
        false
    }
    async fn stream_input_with_client_message_id(
        &self,
        content: Value,
        client_message_id: Option<String>,
    ) -> Result<(), RuntimeError> {
        let _ = client_message_id;
        self.stream_input(content).await
    }
    /// Whether `stream_input_with_delivery_order` fires its `submitted` signal
    /// before full turn settlement (true for ACP, whose `session/prompt` awaits
    /// the entire turn). Runtimes whose prompt RPC returns on acceptance leave
    /// this `false` so callers avoid spawning a submission watcher.
    fn signals_prompt_submission(&self) -> bool {
        false
    }
    /// A runtime that accepts overlapping prompts may release the order guard
    /// after submitting this request and continue awaiting its acknowledgement.
    /// Runtimes whose prompt call awaits the full turn (ACP) also consume
    /// `submitted` once the request hits the wire so queue callers need not
    /// block for the entire turn.
    async fn stream_input_with_delivery_order(
        &self,
        content: Value,
        client_message_id: Option<String>,
        _order: &mut Option<tokio::sync::OwnedMutexGuard<()>>,
        _submitted: &mut Option<tokio::sync::oneshot::Sender<()>>,
    ) -> Result<(), RuntimeError> {
        self.stream_input_with_client_message_id(content, client_message_id)
            .await
    }
    /// Dispatch a provider-native user shell command. Shared orchestration only
    /// calls this when the adapter advertises `ProviderNative`.
    async fn run_user_shell_command(&self, _command: &str) -> Result<(), RuntimeError> {
        Err(RuntimeError::new(
            "provider-native user shell commands are not supported by this runtime",
        ))
    }
    /// Optional barrier for runtimes whose prompt method returns after input
    /// acceptance. Held by dispatch through input delivery, and by cancellation
    /// through readiness publication. Runtimes that await the entire turn must
    /// leave this unset so controls can run concurrently with their prompt.
    async fn turn_control_guard(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        None
    }
    /// Stop the running turn. A runtime that can tell no turn was running
    /// returns [`RuntimeError::NothingToInterrupt`]: no stopped turn will be
    /// reported, so the host drops its stop mark instead of ending the next
    /// turn with it.
    async fn interrupt(&self) -> Result<(), RuntimeError>;
    /// Before a user Stop: withdraw the follow-ups (`client_message_ids`, as
    /// given to `stream_input_with_client_message_id`) the runtime holds but
    /// has not taken into a turn, so none starts a turn after the stop.
    /// Returns those withdrawn; the others were taken in and stop with the
    /// turn. A runtime that never keeps a follow-up past a stop (it fails it
    /// with [`RuntimeError::InputWithdrawn`]) withdraws nothing here.
    async fn withdraw_pending_inputs(&self, _client_message_ids: &[String]) -> WithdrawnInputs {
        WithdrawnInputs::default()
    }
    /// Stop the running turn because the machine is about to sleep. The OS
    /// does not wait long, so a runtime whose `interrupt` can take more than a
    /// few seconds (waiting out an agent that ignores the stop) overrides this
    /// with a shorter bound; the stop's contract is otherwise `interrupt`'s.
    async fn interrupt_before_sleep(&self) -> Result<(), RuntimeError> {
        self.interrupt().await
    }
    /// Forcefully terminate a runtime that stayed busy past the cooperative
    /// stop grace. Takes `&self` so a watchdog can escalate even while an ACP
    /// prompt task holds a read lock on the runtime handle. Returns `true` when
    /// termination was triggered (and a stop-escalation error queued on the
    /// stream when still open).
    async fn terminate_unresponsive_stop(&self, _reason: String) -> bool {
        false
    }
    async fn compact(&self) -> Result<(), RuntimeError> {
        Err(RuntimeError::new(
            "compaction is not supported by this runtime",
        ))
    }
    /// Apply a goal action the goal offers as native, and return the goal the
    /// provider confirmed, `None` once it has none.
    async fn change_goal(
        &self,
        _action: super::GoalAction,
    ) -> Result<Option<super::RuntimeGoal>, RuntimeError> {
        Err(RuntimeError::new(
            "goal changes are not supported by this runtime",
        ))
    }
    /// Release local resources even when graceful provider shutdown fails.
    /// The message stream should end once the runtime is closed. Callers may
    /// close a runtime twice (the shutdown, then its idle reader): a second
    /// close should not ask the stopped provider again.
    async fn close(&mut self) -> Result<(), RuntimeError>;
    /// The barrier this runtime's tools wait on, when the runtime can hold
    /// its tools. The host then delivers a prompt before its pre-turn work is
    /// done, holding the barrier until it is. `None`: finish that work first.
    fn tool_barrier(&self) -> Option<std::sync::Arc<super::RuntimeToolBarrier>> {
        None
    }
    async fn set_model(&self, model: &str) -> Result<(), RuntimeError>;
    async fn set_permission_mode(&self, mode: RuntimePermissionMode) -> Result<(), RuntimeError>;
    /// Whether `set_permission_mode(mode)` gives this runtime all of `mode`.
    /// `false`: its next turns run in `mode`, but something fixed at spawn (such
    /// as pre-approved tools) still follows the mode it was spawned in, so the
    /// host respawns it at the next prompt.
    fn applies_permission_mode_in_place(&self, _mode: &RuntimePermissionMode) -> bool {
        true
    }
    /// Optional provider runtime hook for access/autonomy controls that can be
    /// updated without respawning a session.
    async fn set_access_mode(&self, _mode: RuntimeAccessMode) -> Result<(), RuntimeError> {
        Err(RuntimeError::new(
            "access mode changes are not supported by this runtime",
        ))
    }
    fn applies_thinking_effort_in_place(&self) -> bool {
        false
    }
    /// Whether this runtime was started to suggest next messages
    /// ([`super::RuntimeSpawnConfig::prompt_suggestions`]); the host respawns
    /// it when the user's choice changed since. `None`: it never suggests any,
    /// whatever the choice.
    fn prompt_suggestions(&self) -> Option<bool> {
        None
    }
    async fn set_thinking_effort(&self, _effort: Option<String>) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_fast_mode(&self, _enabled: bool) -> Result<(), RuntimeError> {
        Err(RuntimeError::new(
            "fast mode changes are not supported by this runtime",
        ))
    }
    /// Authoritative live configuration advertised by this runtime. `None`
    /// distinguishes an unsupported native adapter from an ACP session that
    /// legitimately advertises zero options.
    async fn session_config_snapshot(&self) -> Option<RuntimeSessionConfigSnapshot> {
        None
    }
    /// Set one opaque live configuration option and return the complete list
    /// the runtime reports afterward. Implementations must replace their local
    /// snapshot rather than patching it from the request.
    async fn set_session_config_option(
        &self,
        _config_id: &str,
        _value: RuntimeSessionConfigValue,
    ) -> Result<RuntimeSessionConfigSnapshot, RuntimeError> {
        Err(RuntimeError::new(
            "session configuration options are not supported by this runtime",
        ))
    }
    async fn respond_permission(
        &self,
        _response: RuntimePermissionResponse,
    ) -> Result<(), RuntimeError> {
        Err(RuntimeError::new(
            "permission responses are not supported by this runtime",
        ))
    }
    fn permission_response_kind(&self, _request_id: &str) -> RuntimePermissionResponseKind {
        RuntimePermissionResponseKind::Normal
    }
    /// The user closed `request_id` without answering. `Ok(true)` when the
    /// agent never waited on it (a question asked without blocking): the
    /// runtime dropped it and the turn goes on. `Ok(false)`, the default, means
    /// the agent is blocked on it, so the caller denies it and stops the turn.
    async fn dismiss_nonblocking_request(&self, _request_id: &str) -> Result<bool, RuntimeError> {
        Ok(false)
    }
    /// Pid of the runtime's own process, when it has one. Port attribution
    /// walks process ancestry from it to find servers the agent started.
    fn pid(&self) -> Option<u32>;
}

#[cfg(any(test, feature = "test-support"))]
pub(super) mod test_support {
    use async_trait::async_trait;

    use super::super::config::RuntimePermissionMode;
    use super::super::error::RuntimeError;
    use super::{AgentRuntimeSession, RuntimeMessageRx};

    pub struct DummySession;

    #[async_trait]
    impl AgentRuntimeSession for DummySession {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            let (_tx, rx) = tokio::sync::mpsc::channel(1);
            rx
        }

        async fn session_id(&self) -> Option<String> {
            Some("dummy".to_string())
        }

        async fn stream_input(&self, _content: serde_json::Value) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn close(&mut self) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn set_model(&self, _model: &str) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn set_permission_mode(
            &self,
            _mode: RuntimePermissionMode,
        ) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn set_thinking_effort(&self, _effort: Option<String>) -> Result<(), RuntimeError> {
            Ok(())
        }

        fn pid(&self) -> Option<u32> {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    use async_trait::async_trait;
    use serde_json::json;
    use tokio::sync::{mpsc, Barrier, Notify, RwLock};

    use super::super::config::RuntimePermissionMode;
    use super::super::error::RuntimeError;
    use super::super::permission::{RuntimePermissionDecision, RuntimePermissionResponse};
    use super::test_support::DummySession;
    use super::{AgentRuntimeSession, RuntimeMessageRx};

    #[tokio::test]
    async fn session_default_permission_response_is_unsupported() {
        let session = DummySession;
        let error = session
            .respond_permission(RuntimePermissionResponse {
                request_id: "req".to_string(),
                decision: RuntimePermissionDecision::AllowOnce,
                option_id: None,
                feedback: None,
                updated_input: None,
            })
            .await
            .expect_err("default session permission response should be unsupported");

        assert!(error
            .to_string()
            .contains("permission responses are not supported"));
    }

    #[tokio::test]
    async fn default_available_mcp_servers_is_empty() {
        let session = DummySession;

        let servers = session.available_mcp_servers().await.unwrap();

        assert!(servers.is_empty());
    }

    struct PermissionWhileStreamingSession {
        stream_entered: Arc<Barrier>,
        release_stream: Arc<Notify>,
        permission_seen: Arc<AtomicBool>,
    }

    #[async_trait]
    impl AgentRuntimeSession for PermissionWhileStreamingSession {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            let (_tx, rx) = mpsc::channel(1);
            rx
        }

        async fn session_id(&self) -> Option<String> {
            Some("concurrent".to_string())
        }

        async fn stream_input(&self, _content: serde_json::Value) -> Result<(), RuntimeError> {
            self.stream_entered.wait().await;
            self.release_stream.notified().await;
            Ok(())
        }

        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn close(&mut self) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn set_model(&self, _model: &str) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn set_permission_mode(
            &self,
            _mode: RuntimePermissionMode,
        ) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn respond_permission(
            &self,
            _response: RuntimePermissionResponse,
        ) -> Result<(), RuntimeError> {
            self.permission_seen.store(true, Ordering::SeqCst);
            Ok(())
        }

        fn pid(&self) -> Option<u32> {
            None
        }
    }

    #[tokio::test]
    async fn permission_response_can_run_while_prompt_stream_is_in_flight() {
        let stream_entered = Arc::new(Barrier::new(2));
        let release_stream = Arc::new(Notify::new());
        let permission_seen = Arc::new(AtomicBool::new(false));
        let query = Arc::new(RwLock::new(Box::new(PermissionWhileStreamingSession {
            stream_entered: Arc::clone(&stream_entered),
            release_stream: Arc::clone(&release_stream),
            permission_seen: Arc::clone(&permission_seen),
        }) as Box<dyn AgentRuntimeSession>));

        let stream_query = Arc::clone(&query);
        let stream_task = tokio::spawn(async move {
            let q = stream_query.read().await;
            q.stream_input(json!("prompt")).await
        });
        stream_entered.wait().await;

        let response = RuntimePermissionResponse {
            request_id: "req-second".to_string(),
            decision: RuntimePermissionDecision::AllowOnce,
            option_id: None,
            feedback: None,
            updated_input: None,
        };
        tokio::time::timeout(std::time::Duration::from_millis(100), async {
            let q = query.read().await;
            q.respond_permission(response).await
        })
        .await
        .expect("permission response should not wait for the prompt turn")
        .unwrap();
        assert!(permission_seen.load(Ordering::SeqCst));

        release_stream.notify_waiters();
        stream_task.await.unwrap().unwrap();
    }
}
