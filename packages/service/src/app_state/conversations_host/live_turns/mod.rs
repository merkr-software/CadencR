//! Exercise the real child reader, SQLite reply waits and parent prompt dispatch.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::ws::Message;
use serde_json::Value;
use tokio::sync::{mpsc, Mutex};
use tokio::time::{advance, timeout, Duration};

use crate::app_state::AppState;
use crate::domain::agents::adapter::{
    AgentRuntimeSession, RuntimeAssistantMessage, RuntimeContentBlock, RuntimeError, RuntimeEvent,
    RuntimeEventKind, RuntimeEventMetadata, RuntimeMessageRx, RuntimePermissionMode,
    RuntimeResultError, ScheduledWakeup,
};
use crate::domain::agents::providers::DEFAULT_PROVIDER;
use crate::domain::ws_session::handler::test_support::{background_snapshot as tasks, *};
use crate::domain::ws_session::handler::SdkSessions;
use crate::domain::ws_session::protocol::WsEnvelope;
use crate::shared::migrate::{run_migrations, MigrationContext};
use cadencr_conversations::state::ConversationsContext;

mod gate_cancellation;
mod peer_replies;
mod replies;

// Reader and runtime-hold registries are shared by parallel tests.
static NEXT_CHILD: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1_007_521);
const PARENT: i64 = 7520;

struct Pair {
    child: i64,
    app: ConversationsContext,
    service: AppState,
    sessions: SdkSessions,
    events: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    frames: mpsc::UnboundedReceiver<Message>,
    replies: mpsc::UnboundedReceiver<Value>,
    _project: tempfile::TempDir,
}

impl Pair {
    async fn new(kind: &str) -> Self {
        Self::start(Some(kind)).await
    }

    /// The child's reader, and a request of the parent of `kind` when given
    /// (its turn begun).
    async fn start(kind: Option<&str>) -> Self {
        let child = NEXT_CHILD.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let project = tempfile::tempdir().unwrap();
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'Project', ?)")
            .bind(project.path().to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        let service = AppState::with_pool(pool);
        let app = service.conversations_context();
        let (delivered, replies) = mpsc::unbounded_channel();
        let mut handles = HashMap::new();
        for id in [PARENT, child] {
            sqlx::query("INSERT INTO features (id, project_id, title) VALUES (?, 1, ?)")
                .bind(id)
                .bind(id.to_string())
                .execute(&app.write_pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO agent_sessions (id, feature_id, agent_type, runtime_provider, model, status)
                         VALUES (?, ?, 'session', ?, 'sonnet', 'running')")
                .bind(id).bind(id).bind(DEFAULT_PROVIDER).execute(&app.write_pool).await.unwrap();
            let runtime = RecordingRuntime {
                delivered: delivered.clone(),
            };
            let handle = running_handle(id, DEFAULT_PROVIDER, project.path(), runtime);
            handles.insert(id, handle);
            app.session_status_tx.broadcast_running(id, id);
        }
        let sessions = Arc::new(Mutex::new(handles));
        app.session_runtimes
            .bind_feature(PARENT, PARENT, &sessions)
            .await;
        app.active_turns.begin_turn(PARENT, &sessions).await;
        let (events, rx) = mpsc::channel(16);
        let (tx, frames) = mpsc::unbounded_channel();
        let pair = Self {
            child,
            app,
            service,
            sessions,
            events,
            frames,
            replies,
            _project: project,
        };
        if let Some(kind) = kind {
            pair.request(kind).await;
        }
        spawn_test_stream_reader(
            &pair.app,
            child,
            child,
            rx,
            tx,
            pair.sessions.clone(),
            DEFAULT_PROVIDER,
        );
        pair
    }

    async fn request(&self, kind: &str) -> i64 {
        let request = self.arm(kind).await;
        self.app
            .active_turns
            .begin_turn(self.child, &self.sessions)
            .await;
        request
    }

    async fn arm(&self, kind: &str) -> i64 {
        let pool = &self.app.write_pool;
        let request = sqlx::query_scalar(
            "INSERT INTO agent_messages (session_id, role, content, message_type)
             VALUES (?, 'user', 'do the work', 'user_message') RETURNING id",
        )
        .bind(self.child)
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_session_reply_waits
                 (requester_session_id, responder_session_id, request_message_id, kind, status,
                  armed_at)
             VALUES (?, ?, ?, ?, 'armed', datetime('now'))",
        )
        .bind(PARENT)
        .bind(self.child)
        .bind(request)
        .bind(kind)
        .execute(pool)
        .await
        .unwrap();
        request
    }

    async fn send(&self, event: RuntimeEvent) {
        self.events.send(Ok(event)).await.unwrap();
    }

    /// Wait until the reader handled every event sent so far: it takes the
    /// next one only once it is done with the last.
    async fn handled(&self) {
        self.send(RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::Other,
        ))
        .await;
        let deadline = RealDeadline::start();
        while self.events.capacity() < self.events.max_capacity() {
            deadline.check("the reader stalled");
            tokio::task::yield_now().await;
        }
    }

    async fn frame(&mut self, action: &str) -> Value {
        while let Some(frame) = recv_bounded(&mut self.frames).await {
            if let Message::Text(text) = frame {
                let env: WsEnvelope = serde_json::from_str(&text).unwrap();
                if env.action == action {
                    return env.payload;
                }
                assert_ne!(env.action, "error", "{:?}", env.payload);
            }
        }
        panic!("reader closed before {action}");
    }

    async fn text(&self, text: &str) {
        self.send(RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::AssistantMessage {
                message: RuntimeAssistantMessage {
                    model: None,
                    content: vec![RuntimeContentBlock::Text { text: text.into() }],
                },
                parent_tool_use_id: None,
            },
        ))
        .await;
    }

    async fn finish(&mut self, text: &str) {
        self.text(text).await;
        self.send(result_event()).await;
        assert_eq!(self.frame("ended").await["reason"], "turn_complete");
        // The server refresh follows the reply decision and queue drain.
        self.frame("mcp_servers").await;
        assert_eq!(db_status(&self.app, self.child).await, "completed");
    }

    async fn wait_status(&self) -> String {
        sqlx::query_scalar("SELECT status FROM agent_session_reply_waits WHERE id = 1")
            .fetch_one(&self.app.write_pool)
            .await
            .unwrap()
    }

    async fn launch(&mut self) {
        self.send(message_start("sonnet")).await;
        self.send(tasks(1)).await;
        self.finish("waiting for hook").await;
        assert_eq!(self.wait_status().await, "armed");
        assert!(self.replies.try_recv().is_err());
    }

    fn reply(&mut self) -> String {
        let content = self.replies.try_recv().expect("prompt sent to parent");
        content.as_str().unwrap().to_string()
    }
}
