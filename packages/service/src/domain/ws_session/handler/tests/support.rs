//! Shared test scaffolding for the handler dispatch-layer tests: the
//! glob re-exports the per-test files rely on, the in-memory mock runtime
//! sessions, and the small `make_*` / `init_session*` helpers.

#![allow(unused_imports)]

// Re-export the handler-internal helpers and types the tests reach for.
// `super::super` is the `handler` module; these mirror the imports the
// pre-split inline `tests` module pulled in via `super::*`.
pub(super) use super::super::dispatch::dispatch_envelope;
pub(super) use super::super::helpers::{
    default_permission_mode, default_permission_mode_wire, parse_permission_mode, parse_session_id,
    persist_and_close_query, post_plan_approval_mode_wire, send_error, send_runtime_session_id,
};
pub(super) use super::super::session_prompt;
pub(super) use super::super::types::{QueryState, SdkHandle, SdkSessions, SessionConfig, WsSender};

pub(super) use crate::domain::conversations::state::ConversationsContext;
pub(super) use crate::domain::ws_session::persistence::WsSessionPersistence;
pub(super) use crate::domain::ws_session::protocol::*;
pub(super) use axum::extract::ws::Message;
pub(super) use std::collections::HashMap;
pub(super) use std::path::PathBuf;
pub(super) use std::sync::atomic::AtomicBool;
pub(super) use std::sync::Arc;
pub(super) use tokio::sync::{mpsc, Mutex, RwLock};

pub(super) use crate::domain::agents::adapter::{
    AgentRuntimeSession, RuntimeAccessMode, RuntimeError, RuntimeEvent, RuntimeEventKind,
    RuntimeMcpServerStatus, RuntimeMessageRx, RuntimePermissionMode, RuntimeSessionHandle,
    RuntimeSessionWeakHandle,
};
pub(super) use cadencr_claude_code::ClaudeCodeSession;
pub(super) use claude_agent_sdk_rs::Query;
pub(super) use serde_json::Value;

// Re-exported so the `use super::support::*` glob keeps reaching it; the body
// lives in its own module to keep this file under the size limit.
pub(super) use super::reader_spawn::{
    spawn_test_stream_reader, spawn_test_stream_reader_for_runtime,
    spawn_test_stream_reader_with_cleanup,
};

pub(crate) struct InPlaceEffortSession {
    message_rx: Option<RuntimeMessageRx>,
    pub(crate) pid: Option<u32>,
}

pub(crate) struct BlockingFollowUpSession {
    message_rx: Option<RuntimeMessageRx>,
    release: Arc<tokio::sync::Notify>,
}

pub(crate) struct RejectingModeSession {
    message_rx: Option<RuntimeMessageRx>,
}

impl InPlaceEffortSession {
    pub(crate) fn new() -> Self {
        let (_tx, rx) = mpsc::channel(1);
        Self {
            message_rx: Some(rx),
            pid: None,
        }
    }
}

impl BlockingFollowUpSession {
    pub(crate) fn new(release: Arc<tokio::sync::Notify>) -> Self {
        let (_tx, rx) = mpsc::channel(1);
        Self {
            message_rx: Some(rx),
            release,
        }
    }
}

impl RejectingModeSession {
    pub(crate) fn new() -> Self {
        let (_tx, rx) = mpsc::channel(1);
        Self {
            message_rx: Some(rx),
        }
    }
}

#[async_trait::async_trait]
impl AgentRuntimeSession for InPlaceEffortSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        self.message_rx.take().unwrap()
    }

    async fn session_id(&self) -> Option<String> {
        Some("runtime-session".to_string())
    }

    async fn stream_input(&self, _content: Value) -> Result<(), RuntimeError> {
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

    async fn set_permission_mode(&self, _mode: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Ok(())
    }

    fn applies_thinking_effort_in_place(&self) -> bool {
        true
    }

    async fn set_thinking_effort(&self, _effort: Option<String>) -> Result<(), RuntimeError> {
        Ok(())
    }

    fn pid(&self) -> Option<u32> {
        self.pid
    }
}

#[async_trait::async_trait]
impl AgentRuntimeSession for BlockingFollowUpSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        self.message_rx.take().unwrap()
    }

    async fn session_id(&self) -> Option<String> {
        Some("runtime-session".to_string())
    }

    async fn stream_input(&self, _content: Value) -> Result<(), RuntimeError> {
        self.release.notified().await;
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

    async fn set_permission_mode(&self, _mode: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Ok(())
    }

    fn pid(&self) -> Option<u32> {
        None
    }
}

#[async_trait::async_trait]
impl AgentRuntimeSession for RejectingModeSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        self.message_rx.take().unwrap()
    }

    async fn session_id(&self) -> Option<String> {
        Some("runtime-session".to_string())
    }

    async fn stream_input(&self, _content: Value) -> Result<(), RuntimeError> {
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

    async fn set_permission_mode(&self, _mode: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Err(RuntimeError::ControlRequestRejected {
            subtype: "set_permission_mode".to_string(),
            message: "requested mode is unavailable".to_string(),
        })
    }

    fn pid(&self) -> Option<u32> {
        None
    }
}

pub(crate) fn make_envelope(domain: &str, action: &str, payload: serde_json::Value) -> WsEnvelope {
    WsEnvelope::new(domain, action, payload)
}

pub(crate) async fn make_test_app_state() -> ConversationsContext {
    ConversationsContext::quiet(make_test_pool().await)
}

/// The whole service behind the conversations, for a test about what another
/// domain does of a turn.
pub(super) async fn make_test_service_context() -> ConversationsContext {
    crate::app_state::AppState::with_pool(make_test_pool().await).conversations_context()
}

pub(super) async fn make_test_pool() -> sqlx::SqlitePool {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    // Create tables needed by handler tests
    sqlx::query(
        r#"CREATE TABLE agent_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                feature_id INTEGER NOT NULL,
                agent_type TEXT NOT NULL DEFAULT 'session',
                status TEXT NOT NULL DEFAULT 'idle',
                runtime_provider TEXT,
                runtime_session_id TEXT,
                model TEXT,
                profile TEXT,
                permission_mode TEXT,
                codex_permission_mode TEXT DEFAULT 'default',
                has_file_changes INTEGER NOT NULL DEFAULT 0,
                started_at TEXT,
                ended_at TEXT,
                pending_questions TEXT,
                pending_permission TEXT,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                context_window INTEGER,
                thinking_effort TEXT,
                fast_mode INTEGER NOT NULL DEFAULT 0,
                runtime_overrides TEXT,
                spawned_read_only_mode TEXT
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    for migration in [
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../service/migrations/20261024210000_session_prompt_queue.sql"
        )),
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../service/migrations/20261026210000_prompt_queue_message_identity.sql"
        )),
        // The queue it merges, empty, so the merge itself can run.
        "CREATE TABLE agent_session_message_queue (id INTEGER PRIMARY KEY, target_session_id INTEGER, content TEXT,
             status TEXT, error TEXT, created_at TEXT, message_uuid TEXT,
             source_session_id INTEGER, attempt_count INTEGER, claim_token TEXT,
             claimed_at TEXT);",
    ] {
        sqlx::raw_sql(migration).execute(&pool).await.unwrap();
    }

    sqlx::query(
        r#"CREATE TABLE agent_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
                role TEXT,
                content TEXT NOT NULL DEFAULT '',
                message_type TEXT NOT NULL DEFAULT 'text',
                tool_name TEXT,
                tool_use_id TEXT,
                parent_tool_use_id TEXT,
                model TEXT,
                message_uuid TEXT,
                delivery_state TEXT CHECK (delivery_state IS NULL OR delivery_state IN ('pending_agent', 'received_agent', 'delivery_unknown', 'delivery_failed')),
                received_through INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    // The unified queue upgrade can match receipts already stored in these
    // transcript tables, so it must run after both are created.
    sqlx::raw_sql(concat!(
        "CREATE TABLE agent_message_origins (
            message_id INTEGER PRIMARY KEY REFERENCES agent_messages(id) ON DELETE CASCADE,
            origin_kind TEXT NOT NULL,
            source_session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
            source_feature_id INTEGER,
            source_project_id INTEGER,
            source_message_id INTEGER REFERENCES agent_messages(id) ON DELETE SET NULL,
            note TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../service/migrations/20261122010000_unified_session_queue.sql"
        ))
    ))
    .execute(&pool)
    .await
    .unwrap();
    // The sub-agent registry the reader writes.
    sqlx::raw_sql(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../service/migrations/20261030120000_subagent_runs.sql"
    )))
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        r#"CREATE TABLE agent_message_dispatches (
                message_id INTEGER PRIMARY KEY REFERENCES agent_messages(id) ON DELETE CASCADE,
                status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatching', 'dispatched', 'error')),
                attempt_count INTEGER NOT NULL DEFAULT 0,
                claim_token TEXT,
                claimed_at TEXT,
                dispatched_at TEXT,
                error TEXT,
                await_reply INTEGER NOT NULL DEFAULT 0 CHECK (await_reply IN (0, 1)),
                link_to_current_session INTEGER NOT NULL DEFAULT 1 CHECK (link_to_current_session IN (0, 1)),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "CREATE UNIQUE INDEX idx_agent_messages_session_message_uuid
         ON agent_messages(session_id, message_uuid) WHERE message_uuid IS NOT NULL",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Persisting a prompt also counts it in the usage stats, in the same
    // transaction.
    sqlx::query(
        r#"CREATE TABLE provider_usage_stats (
                day TEXT NOT NULL,
                provider_id TEXT NOT NULL,
                model_id TEXT NOT NULL DEFAULT '',
                thinking_effort TEXT NOT NULL DEFAULT '',
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                user_messages INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (day, provider_id, model_id, thinking_effort)
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    // Native usage reports keep a durable, provider-scoped replay identity.
    sqlx::query(
        "CREATE TABLE provider_usage_events (
            session_id INTEGER NOT NULL,
            provider_id TEXT NOT NULL,
            event_id TEXT NOT NULL,
            PRIMARY KEY (session_id, provider_id, event_id),
            FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
        )",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        r#"CREATE TABLE session_runtime_ids (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL,
                runtime_session_id TEXT NOT NULL,
                created_at TEXT
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    // Used by Stop, stream readers, and automatic prompt-queue delivery.
    for migration in [
        include_str!("../../../../../migrations/20261026230000_restart_continuations.sql"),
        include_str!("../../../../../migrations/20261120143700_restart_background_work.sql"),
        include_str!("../../../../../migrations/20261120183000_restart_stop_and_quit_intent.sql"),
        include_str!(
            "../../../../../migrations/20261126120000_restart_work_ownership_and_stop_markers.sql"
        ),
        include_str!("../../../../../migrations/20261214120000_restart_background_task_labels.sql"),
    ] {
        sqlx::raw_sql(migration).execute(&pool).await.unwrap();
    }

    sqlx::query(
        r#"CREATE TABLE projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL DEFAULT '',
                path TEXT NOT NULL
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        r#"CREATE TABLE features (
                id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                project_id INTEGER NOT NULL DEFAULT 1,
                title TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    // The user's prompt cancels the resume planned after a spent limit.
    sqlx::raw_sql(
        "CREATE TABLE schedules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            feature_id INTEGER,
            enabled INTEGER NOT NULL DEFAULT 1,
            next_run_at TEXT,
            claim_token TEXT,
            revision INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE session_goals (
            session_id INTEGER PRIMARY KEY NOT NULL,
            runtime_session_id TEXT NOT NULL,
            goal TEXT NOT NULL,
            dismissed INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT
        );
        CREATE TABLE quota_pauses (
            feature_id INTEGER PRIMARY KEY NOT NULL,
            schedule_id INTEGER REFERENCES schedules(id) ON DELETE CASCADE
        );",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Feature directory resolution reads `worktree_path` here and surfaces a
    // missing table as an error instead of silently using the project root.
    sqlx::query(
        "CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT, \
         PRIMARY KEY (feature_id, key))",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'Test Project', '/tmp/test')")
        .execute(&pool)
        .await
        .unwrap();

    // Insert default features for tests that reference feature_id = 1 or 2.
    sqlx::query(
        "INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Test Feature'), (2, 1, 'Second Feature')",
    )
        .execute(&pool)
        .await
        .unwrap();

    pool
}

/// Helper: send a session.init envelope and return the db_session_id from the response.
pub(crate) async fn init_session(
    tx: &WsSender,
    rx: &mut mpsc::UnboundedReceiver<Message>,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
    feature_id: i64,
) -> String {
    init_session_with_payload(
        tx,
        rx,
        sdk_sessions,
        app_state,
        SessionInitPayload {
            provider: None,
            model: None,
            thinking_effort: None,
            permission_mode: None,
            system_prompt: None,
            cwd: Some("/tmp/test".to_string()),
            feature_id: Some(feature_id),
        },
    )
    .await
}

pub(crate) async fn init_session_with_payload(
    tx: &WsSender,
    rx: &mut mpsc::UnboundedReceiver<Message>,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
    payload: SessionInitPayload,
) -> String {
    init_session_and_get_response(tx, rx, sdk_sessions, app_state, payload)
        .await
        .session_id
}

pub(crate) async fn init_session_and_get_response(
    tx: &WsSender,
    rx: &mut mpsc::UnboundedReceiver<Message>,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
    payload: SessionInitPayload,
) -> SessionInitializedPayload {
    let envelope = make_envelope("session", "init", serde_json::to_value(payload).unwrap());
    dispatch_envelope(envelope, tx, sdk_sessions, app_state).await;

    let msg = rx.recv().await.unwrap();
    if let Message::Text(text) = msg {
        let env: WsEnvelope = serde_json::from_str(&text).unwrap();
        assert_eq!(
            env.action, "initialized",
            "unexpected payload: {:?}",
            env.payload
        );
        serde_json::from_value(env.payload).unwrap()
    } else {
        panic!("expected text message");
    }
}

pub(crate) async fn assert_next_persistence_status(
    rx: &mut mpsc::UnboundedReceiver<Message>,
    expected: PersistenceStatusState,
) {
    let message = tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv())
        .await
        .expect("timed out waiting for transcript durability snapshot")
        .expect("session channel closed before durability snapshot");
    let Message::Text(text) = message else {
        panic!("expected text status message")
    };
    let envelope: WsEnvelope = serde_json::from_str(&text).unwrap();
    assert_eq!(envelope.domain, "session");
    assert_eq!(envelope.action, "persistence_status");
    let payload: SessionPersistenceStatusPayload =
        serde_json::from_value(envelope.payload).unwrap();
    assert_eq!(payload.status, expected);
    assert!(!payload.message.is_empty());
}

/// Helper: insert an SdkHandle with QueryState::Active using a test stub Query.
pub(crate) fn make_active_handle(feature_id: i64, session_id: Option<String>) -> SdkHandle {
    let query = Query::new_test_stub(session_id);
    let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
    SdkHandle {
        identity: crate::domain::ws_session::runtime::state::RuntimeHandleIdentity::default(),
        state: QueryState::Active {
            query: Arc::new(RwLock::new(Box::new(ClaudeCodeSession::from_query(query)))),
            permission_tx,
        },
        feature_id,
        runtime_provider: crate::domain::agents::providers::DEFAULT_PROVIDER.to_string(),
        desired_model: Some("sonnet".to_string()),
        spawned_model: Some("sonnet".to_string()),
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
            cwd: PathBuf::from("/tmp/test"),
            canonical_cwd: PathBuf::from("/tmp/test"),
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

pub(crate) fn make_in_place_effort_handle(feature_id: i64) -> SdkHandle {
    let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
    SdkHandle {
        identity: crate::domain::ws_session::runtime::state::RuntimeHandleIdentity::default(),
        state: QueryState::Active {
            query: Arc::new(RwLock::new(Box::new(InPlaceEffortSession::new()))),
            permission_tx,
        },
        feature_id,
        runtime_provider: "opencode".to_string(),
        desired_model: Some("openai/gpt-5.4".to_string()),
        spawned_model: Some("openai/gpt-5.4".to_string()),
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
            cwd: PathBuf::from("/tmp/test"),
            canonical_cwd: PathBuf::from("/tmp/test"),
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

/// Register a Claude custom model with known effort metadata. Catalog lookups
/// merge custom models on top of whatever the installed CLI reports, so tests
/// that depend on a model's thinking levels stay independent of the machine.
pub(crate) async fn add_claude_custom_model(
    app_state: &ConversationsContext,
    model_id: &str,
    levels: &[&str],
    default_level: Option<&str>,
) {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS claude_code_custom_models (\
            id INTEGER PRIMARY KEY, \
            model_id TEXT NOT NULL UNIQUE, \
            label TEXT NOT NULL, \
            description TEXT, \
            supports_effort BOOLEAN, \
            supported_effort_levels_json TEXT, \
            default_effort_level TEXT, \
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP\
        )",
    )
    .execute(&app_state.write_pool)
    .await
    .unwrap();
    crate::domain::agents::claude_code::custom_models::upsert_custom_model(
        &app_state.write_pool,
        model_id,
        model_id,
        None,
        crate::domain::agents::claude_code::custom_models::CustomModelEffort {
            supports_effort: Some(true),
            supported_effort_levels: Some(levels.iter().map(|level| level.to_string()).collect()),
            default_effort_level: default_level.map(ToOwned::to_owned),
        },
    )
    .await
    .unwrap();
}

pub(super) fn message_start(model: &str) -> RuntimeEvent {
    RuntimeEvent::new(
        crate::domain::agents::adapter::RuntimeEventMetadata {
            session_id: Some("cli".into()),
            raw: serde_json::json!({ "type": "stream_event" }),
            ..Default::default()
        },
        RuntimeEventKind::StreamEvent {
            event: crate::domain::agents::adapter::RuntimeStreamEvent::MessageStart {
                model: Some(model.into()),
                input_tokens: None,
            },
            parent_tool_use_id: None,
        },
    )
}

/// A provider `Result` event: the turn ended.
pub(crate) fn result_event() -> RuntimeEvent {
    RuntimeEvent::new(
        crate::domain::agents::adapter::RuntimeEventMetadata::default(),
        RuntimeEventKind::Result,
    )
}

pub(crate) async fn insert_running_session(
    app_state: &ConversationsContext,
    db_session_id: i64,
    feature_id: i64,
) {
    sqlx::query(
        "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (?, ?, 'session', 'running')",
    )
    .bind(db_session_id)
    .bind(feature_id)
    .execute(&app_state.write_pool)
    .await
    .unwrap();
}

pub(crate) async fn db_status(app_state: &ConversationsContext, db_session_id: i64) -> String {
    sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = ?")
        .bind(db_session_id)
        .fetch_one(&app_state.write_pool)
        .await
        .unwrap()
}

/// A live runtime that only records the prompts it is given.
pub(crate) struct RecordingRuntime {
    pub(crate) delivered: mpsc::UnboundedSender<Value>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for RecordingRuntime {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        mpsc::channel(1).1
    }
    async fn session_id(&self) -> Option<String> {
        None
    }
    async fn stream_input(&self, content: Value) -> Result<(), RuntimeError> {
        self.delivered.send(content).unwrap();
        Ok(())
    }
    async fn interrupt(&self) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn close(&mut self) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_model(&self, _: &str) -> Result<(), RuntimeError> {
        Ok(())
    }
    async fn set_permission_mode(&self, _: RuntimePermissionMode) -> Result<(), RuntimeError> {
        Ok(())
    }
    fn pid(&self) -> Option<u32> {
        None
    }
}

/// Under `start_paused`, tokio jumps the clock to the next timer whenever
/// the runtime idles — including while sqlx waits on its SQLite worker
/// thread, which then trips the pool's acquire timeout. A task that keeps
/// yielding keeps the runtime busy, so only `time::advance` moves the clock.
pub(crate) struct FrozenClock(tokio::task::JoinHandle<()>);

impl Drop for FrozenClock {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) fn freeze_paused_clock() -> FrozenClock {
    FrozenClock(tokio::spawn(async {
        loop {
            tokio::task::yield_now().await;
        }
    }))
}

/// The frozen clock disables tokio timeouts, so waits are bounded in real
/// time: a reader that stalls fails the test instead of hanging it.
pub(super) struct RealDeadline(std::time::Instant);

impl RealDeadline {
    pub(super) fn new() -> Self {
        Self(std::time::Instant::now() + std::time::Duration::from_secs(30))
    }

    pub(super) fn check(&self, what: &str) {
        assert!(std::time::Instant::now() < self.0, "{what}");
    }
}

pub(super) async fn recv_bounded<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> Option<T> {
    let deadline = RealDeadline::new();
    loop {
        match rx.try_recv() {
            Ok(message) => return Some(message),
            Err(mpsc::error::TryRecvError::Disconnected) => return None,
            Err(mpsc::error::TryRecvError::Empty) => {
                deadline.check("the reader stalled");
                tokio::task::yield_now().await;
            }
        }
    }
}
