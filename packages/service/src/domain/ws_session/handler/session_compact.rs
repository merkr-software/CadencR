use axum::extract::ws::Message;

use super::super::protocol::*;
use super::session_compact_lifecycle::{
    begin_compact, finish_compact_start, persist_compact_command, report_compact_stopped,
    stopped_before_dispatch,
};
use super::session_compact_pending::spawn_pending_runtime_for_compact;
use super::{parse_session_id, send_error, QueryState, SdkHandle, SdkSessions, WsSender};
use crate::domain::agents::adapter::RuntimeCompactionStrategy;
use crate::domain::agents::runtime_adapter;
use crate::domain::conversations::state::ConversationsContext;

pub(super) async fn handle_compact(
    envelope: WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) {
    let payload = match compact_payload(&envelope, sender) {
        Some(payload) => payload,
        None => return,
    };
    let db_session_id = match parse_session_id(&payload.session_id) {
        Some(id) => id,
        None => {
            send_error(
                sender,
                &envelope.id,
                "INVALID_SESSION_ID",
                "Invalid session_id",
            );
            return;
        }
    };

    match compaction_strategy(sdk_sessions, db_session_id).await {
        Ok(RuntimeCompactionStrategy::LiveRuntime) => {
            match persist_compact_command(
                app_state,
                sender,
                db_session_id,
                payload.message_uuid.as_deref(),
            )
            .await
            {
                Ok(true) => {}
                Ok(false) => {
                    if let Err(error) = send_compact_started(sender, &envelope.id) {
                        tracing::warn!(error = %error, "compact.started reply delivery failed");
                    }
                    return;
                }
                Err(message) => {
                    send_error(
                        sender,
                        &envelope.id,
                        "USER_MESSAGE_PERSIST_FAILED",
                        &message,
                    );
                    return;
                }
            }
            handle_active_runtime_compact(
                &envelope.id,
                sender,
                sdk_sessions,
                db_session_id,
                Some(app_state),
            )
            .await;
        }
        Err(message) => send_error(sender, &envelope.id, "COMPACT_REJECTED", &message),
    }
}

fn compact_payload(envelope: &WsEnvelope, sender: &WsSender) -> Option<SessionActionPayload> {
    match serde_json::from_value(envelope.payload.clone()) {
        Ok(payload) => Some(payload),
        Err(error) => {
            send_error(sender, &envelope.id, "INVALID_PAYLOAD", &error.to_string());
            None
        }
    }
}

async fn compaction_strategy(
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
) -> Result<RuntimeCompactionStrategy, String> {
    let sessions = sdk_sessions.lock().await;
    let Some(handle) = sessions.get(&db_session_id) else {
        return Err("Session not found".to_string());
    };
    runtime_adapter(&handle.runtime_provider)
        .and_then(|adapter| adapter.compaction_strategy())
        .ok_or_else(|| "/compact is not supported for this provider".to_string())
}

async fn handle_active_runtime_compact(
    envelope_id: &str,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    app_state: Option<&ConversationsContext>,
) {
    let (was_running, reservation) =
        match begin_compact(sdk_sessions, db_session_id, app_state).await {
            Ok(running) => running,
            Err(error) => {
                send_error(sender, envelope_id, "COMPACT_REJECTED", &error);
                return;
            }
        };
    let query =
        resolve_compact_runtime(envelope_id, sender, sdk_sessions, db_session_id, app_state).await;
    let succeeded = match query {
        Some(query) => {
            start_runtime_compaction(
                &query,
                envelope_id,
                sender,
                sdk_sessions,
                db_session_id,
                app_state,
            )
            .await
        }
        None => false,
    };
    finish_compact_start(
        sdk_sessions,
        db_session_id,
        app_state,
        succeeded,
        was_running,
        reservation,
    )
    .await;
    if succeeded {
        if let Err(error) = send_compact_started(sender, envelope_id) {
            tracing::warn!(error = %error, "compact.started reply delivery failed");
        }
    }
}

async fn resolve_compact_runtime(
    envelope_id: &str,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    app_state: Option<&ConversationsContext>,
) -> Option<crate::domain::agents::adapter::RuntimeSessionHandle> {
    let sessions = sdk_sessions.lock().await;
    let handle = sessions.get(&db_session_id)?;
    match compact_target(handle) {
        CompactTarget::Active => {
            let QueryState::Active { query, .. } = &handle.state else {
                unreachable!("active compaction target has a runtime");
            };
            Some(query.clone())
        }
        CompactTarget::PendingSpawn => {
            let Some(app_state) = app_state else {
                send_error(sender, envelope_id, "INVALID_STATE", "Session not active");
                return None;
            };
            drop(sessions);
            // `begin_compact` marked it working and spawn-pending: a Stop now
            // cancels it (see `stop_session`).
            super::let_controls_through();
            let query = spawn_pending_runtime_for_compact(
                envelope_id,
                sender,
                sdk_sessions,
                db_session_id,
                app_state,
            )
            .await?;
            Some(query)
        }
    }
}

/// Ask the runtime to compact, unless a Stop came first (see `stop_session`):
/// the compaction then gives up before it starts. Decided holding the runtime
/// and its turn-control barrier, as a Stop interrupts, so a later Stop finds
/// the compaction started. Whether it started.
async fn start_runtime_compaction(
    query: &crate::domain::agents::adapter::RuntimeSessionHandle,
    envelope_id: &str,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    app_state: Option<&ConversationsContext>,
) -> bool {
    let runtime = query.read().await;
    let _barrier = runtime.turn_control_guard().await;
    if let Some(feature_id) = stopped_before_dispatch(sdk_sessions, db_session_id).await {
        if let Some(app_state) = app_state {
            report_compact_stopped(app_state, sender, envelope_id, db_session_id, feature_id).await;
        }
        return false;
    }
    match runtime.compact().await {
        Ok(()) => true,
        Err(error) => {
            send_error(sender, envelope_id, "COMPACT_REJECTED", &error.to_string());
            false
        }
    }
}

fn send_compact_started(sender: &WsSender, envelope_id: &str) -> Result<(), String> {
    let reply = WsSessionEvent::CompactStarted(SessionCompactStartedPayload)
        .reply_to(envelope_id)
        .expect("compact started payload should serialize");
    sender
        .send(Message::Text(String::from(reply).into()))
        .map_err(|_| "WebSocket connection closed before compact.started was delivered".to_string())
}

enum CompactTarget {
    Active,
    PendingSpawn,
}

impl CompactTarget {
    #[cfg(test)]
    fn is_pending_spawn(&self) -> bool {
        matches!(self, Self::PendingSpawn)
    }
}

fn compact_target(handle: &SdkHandle) -> CompactTarget {
    match handle.state {
        QueryState::Active { .. } => CompactTarget::Active,
        QueryState::Pending(_) => CompactTarget::PendingSpawn,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;

    use async_trait::async_trait;
    use axum::extract::ws::Message;
    use serde_json::Value;
    use tokio::sync::{mpsc, Mutex};

    use super::{compact_target, compaction_strategy, handle_active_runtime_compact};
    use crate::domain::agents::adapter::{
        AgentRuntimeSession, RuntimeCompactionStrategy, RuntimeError, RuntimeEvent,
        RuntimePermissionMode, RuntimeSpawnConfig,
    };
    use crate::domain::ws_session::handler::{QueryState, SdkHandle, SdkSessions, SessionConfig};

    struct CompactRuntime {
        fail: bool,
        compacts: Arc<AtomicUsize>,
    }

    #[async_trait]
    impl AgentRuntimeSession for CompactRuntime {
        fn take_message_rx(&mut self) -> crate::domain::agents::adapter::RuntimeMessageRx {
            let (_tx, rx) = mpsc::channel::<Result<RuntimeEvent, RuntimeError>>(1);
            rx
        }
        async fn session_id(&self) -> Option<String> {
            Some("runtime".to_string())
        }
        async fn stream_input(&self, _content: Value) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn compact(&self) -> Result<(), RuntimeError> {
            self.compacts.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                Err(RuntimeError::new("compact failed"))
            } else {
                Ok(())
            }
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
        fn pid(&self) -> Option<u32> {
            None
        }
    }

    fn handle_for_provider(provider: &str, state: QueryState) -> SdkHandle {
        SdkHandle {
            identity: crate::domain::ws_session::runtime::state::RuntimeHandleIdentity::default(),
            state,
            feature_id: 1,
            runtime_provider: provider.to_string(),
            desired_model: None,
            spawned_model: None,
            desired_permission_mode: None,
            spawned_permission_mode: None,
            desired_access_mode: None,
            spawned_access_mode: None,
            desired_thinking_effort: None,
            spawned_thinking_effort: None,
            desired_claude_profile: None,
            spawned_claude_profile: None,
            runtime_control_endpoint: None,
            resume_session_id: None,
            config: SessionConfig {
                prompt_receipts: Default::default(),
                cwd: PathBuf::new(),
                canonical_cwd: PathBuf::new(),
                permission_mode: None,
                access_mode: None,
                thinking_effort: None,
                fast_mode: false,
                system_prompt: None,
                allow_bypass_permissions: false,
                claude_profile: None,
                env: None,
                env_unset: Vec::new(),
                overrides: Default::default(),
                runtime_overrides_dirty: false,
                profile_revision: None,
                profile_state_identity: None,
            },
            manual_compact_start: Default::default(),
            manual_compact_spawn_pending: Arc::new(AtomicBool::new(false)),
        }
    }

    #[tokio::test]
    async fn compaction_strategy_returns_live_runtime_for_all_providers() {
        // Both supported providers (Codex / OpenCode-ACP) compact via the
        // live runtime path. SummaryReplay was the legacy OpenCode HTTP
        // strategy and is gone with the removed long-lived transport.
        let sessions: SdkSessions = Arc::new(Mutex::new(HashMap::from([
            (
                1,
                handle_for_provider(
                    crate::domain::agents::codex::PROVIDER_ID,
                    QueryState::Pending(RuntimeSpawnConfig::default()),
                ),
            ),
            (
                2,
                handle_for_provider(
                    crate::domain::agents::opencode::PROVIDER_ID,
                    QueryState::Pending(RuntimeSpawnConfig::default()),
                ),
            ),
        ])));

        assert_eq!(
            compaction_strategy(&sessions, 1).await.unwrap(),
            RuntimeCompactionStrategy::LiveRuntime
        );
        assert_eq!(
            compaction_strategy(&sessions, 2).await.unwrap(),
            RuntimeCompactionStrategy::LiveRuntime
        );
    }

    #[test]
    fn pending_runtime_sessions_are_spawnable_for_compact() {
        let handle = handle_for_provider(
            crate::domain::agents::codex::PROVIDER_ID,
            QueryState::Pending(RuntimeSpawnConfig {
                resume_session_id: Some("thread-1".to_string()),
                ..RuntimeSpawnConfig::default()
            }),
        );

        assert!(compact_target(&handle).is_pending_spawn());
    }

    fn active_sessions(fail: bool) -> SdkSessions {
        active_sessions_counting(fail, Arc::default())
    }

    fn active_sessions_counting(fail: bool, compacts: Arc<AtomicUsize>) -> SdkSessions {
        let (permission_tx, _permission_rx) =
            crate::domain::ws_session::runtime::prompt::permission_response_channel();
        let runtime = Box::new(CompactRuntime { fail, compacts }) as Box<dyn AgentRuntimeSession>;
        Arc::new(Mutex::new(HashMap::from([(
            1,
            handle_for_provider(
                crate::domain::agents::opencode::PROVIDER_ID,
                QueryState::Active {
                    query: Arc::new(tokio::sync::RwLock::new(runtime)),
                    permission_tx,
                },
            ),
        )])))
    }

    #[tokio::test]
    async fn active_runtime_compact_sends_started_reply() {
        let (sender, mut rx) = mpsc::unbounded_channel();
        handle_active_runtime_compact("req-1", &sender, &active_sessions(false), 1, None).await;
        let message = rx.recv().await.unwrap();
        let Message::Text(text) = message else {
            panic!("expected text reply");
        };
        assert!(text.contains("compact.started"));
    }

    #[tokio::test]
    async fn active_runtime_compact_sends_error_reply() {
        let (sender, mut rx) = mpsc::unbounded_channel();
        handle_active_runtime_compact("req-2", &sender, &active_sessions(true), 1, None).await;
        let message = rx.recv().await.unwrap();
        let Message::Text(text) = message else {
            panic!("expected text reply");
        };
        assert!(text.contains("\"error\""));
        assert!(text.contains("compact failed"));
    }

    /// A Stop that lands once the compaction's runtime is up, but before the
    /// runtime is asked to compact, cancels the compaction: no compaction
    /// turn exists yet for the Stop to interrupt.
    #[tokio::test]
    async fn a_stop_before_the_runtime_is_asked_to_compact_cancels_it() {
        let app_state =
            crate::domain::ws_session::handler::tests::support::make_test_app_state().await;
        let compacts = Arc::new(AtomicUsize::new(0));
        let sessions = active_sessions_counting(false, compacts.clone());
        let runtime = match &sessions.lock().await[&1].state {
            QueryState::Active { query, .. } => query.clone(),
            QueryState::Pending(_) => unreachable!("active session"),
        };
        // Holding the runtime parks the compaction right before `compact()`.
        let parked = runtime.write().await;
        let (sender, mut replies) = mpsc::unbounded_channel();
        let compaction = tokio::spawn({
            let (sessions, app_state) = (sessions.clone(), app_state.clone());
            async move {
                handle_active_runtime_compact("req-3", &sender, &sessions, 1, Some(&app_state))
                    .await;
            }
        });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let stop = tokio::spawn({
            let (sessions, app_state) = (sessions.clone(), app_state.clone());
            async move {
                crate::domain::ws_session::handler::session_control::stop_session(
                    &app_state,
                    Some(&sessions),
                    1,
                )
                .await
            }
        });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        drop(parked);

        let bounded = std::time::Duration::from_secs(5);
        tokio::time::timeout(bounded, compaction)
            .await
            .expect("the compaction start returns")
            .unwrap();
        tokio::time::timeout(bounded, stop)
            .await
            .expect("the stop returns")
            .unwrap()
            .expect("the stop is taken");
        assert_eq!(compacts.load(Ordering::SeqCst), 0, "the compaction started");
        let mut reply = String::new();
        while let Ok(Message::Text(text)) = replies.try_recv() {
            reply.push_str(text.as_str());
        }
        assert!(reply.contains("compact.stopped"), "{reply}");
    }
}
