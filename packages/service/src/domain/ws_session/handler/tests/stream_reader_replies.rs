//! Exercise the real child reader, SQLite reply waits and parent prompt dispatch.
use super::stream_reader_background_tasks::background_snapshot as tasks;
use super::support::*;
use crate::domain::agents::adapter::{
    RuntimeAssistantMessage, RuntimeContentBlock, RuntimeEventMetadata, RuntimeResultError,
    ScheduledWakeup,
};
use crate::domain::agents::providers::DEFAULT_PROVIDER;
use crate::domain::mcp::control::reply_wait;
use crate::domain::ws_session::handler::session_control::stop_session;
use crate::shared::migrate::{run_migrations, MigrationContext};
use tokio::time::{advance, timeout, Duration};

// Reader and runtime-hold registries are shared by parallel tests.
static NEXT_CHILD: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1_007_521);
const PARENT: i64 = 7520;

pub(super) struct Pair {
    pub(super) child: i64,
    pub(super) app: ConversationsContext,
    service: crate::app_state::AppState,
    pub(super) sessions: SdkSessions,
    pub(super) events: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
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
    pub(super) async fn start(kind: Option<&str>) -> Self {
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
        let service = crate::app_state::AppState::with_pool(pool);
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
            let mut handle = make_active_handle(id, None);
            handle.config.cwd = project.path().to_path_buf();
            handle.config.canonical_cwd = project.path().to_path_buf();
            handle.state = QueryState::Active {
                query: Arc::new(RwLock::new(Box::new(RecordingRuntime {
                    delivered: delivered.clone(),
                }))),
                permission_tx: session_prompt::permission_response_channel().0,
            };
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
        let mut tx = pool.begin().await.unwrap();
        reply_wait::insert_pending(&mut tx, PARENT, self.child, request, kind)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        reply_wait::arm(pool, self.child, request).await.unwrap();
        request
    }

    pub(super) async fn send(&self, event: RuntimeEvent) {
        self.events.send(Ok(event)).await.unwrap();
    }

    /// Wait until the reader handled every event sent so far: it takes the
    /// next one only once it is done with the last.
    pub(super) async fn handled(&self) {
        self.send(RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::Other,
        ))
        .await;
        let deadline = RealDeadline::new();
        while self.events.capacity() < self.events.max_capacity() {
            deadline.check("the reader stalled");
            tokio::task::yield_now().await;
        }
    }

    pub(super) async fn frame(&mut self, action: &str) -> Value {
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

    pub(super) async fn finish(&mut self, text: &str) {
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

#[tokio::test]
async fn background_shell_replies_with_every_text_after_the_last_wake_turn() {
    let mut pair = Pair::new("spawn").await;
    pair.launch().await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(1)).await;
    pair.finish("waiting for second hook").await;
    assert_eq!(pair.wait_status().await, "armed");
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("both commits landed").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed" link="spawned" request-message-id="1""#));
    assert!(reply.contains(
        "waiting for hook\n\n---\n\nwaiting for second hook\n\n---\n\nboth commits landed\n"
    ));
    assert_eq!(pair.wait_status().await, "delivered");
    assert!(pair.replies.try_recv().is_err());
}

#[tokio::test]
async fn ordinary_turn_immediately_steers_the_parent() {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.finish("ready").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed" link="messaged""#));
    assert!(reply.contains("ready"));
    assert_eq!(pair.wait_status().await, "delivered");
}

#[tokio::test(start_paused = true)]
async fn timeout_reports_the_texts_so_far_once_without_resetting_on_wake() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    advance(Duration::from_secs(3600)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("server still running").await;
    assert!(pair.replies.try_recv().is_err());
    advance(Duration::from_secs(3601)).await;
    // A snapshot also drives the deadline on a continuously active stream.
    pair.send(tasks(1)).await;
    let reply = recv_bounded(&mut pair.replies).await.unwrap();
    let reply = reply.as_str().unwrap();
    assert!(reply.contains(r#"status="waiting""#));
    assert!(reply.contains("still waiting"));
    assert!(
        reply.contains("\nwaiting for hook\n\n---\n\nserver still running\n"),
        "{reply}"
    );
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("late response").await;
    assert!(pair.replies.try_recv().is_err());
}

/// A wait armed before a quit is answered by the resumed child, however long
/// Cadencr stayed closed: the two-hour ceiling counts from the first result
/// that defers the reply in the new runtime, never from when it was armed.
#[tokio::test(start_paused = true)]
async fn a_wait_armed_before_a_restart_gets_a_full_ceiling_in_the_new_runtime() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    sqlx::query("UPDATE agent_session_reply_waits SET armed_at = datetime('now', '-10 hours')")
        .execute(&pair.app.write_pool)
        .await
        .unwrap();
    // The continuation turn re-runs its hook in the background.
    pair.launch().await;
    advance(Duration::from_secs(2 * 3600 - 60)).await;
    pair.send(tasks(1)).await;
    pair.handled().await;
    assert!(pair.replies.try_recv().is_err(), "still within its ceiling");
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("REPORT: hook passed").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#), "{reply}");
    assert!(reply.contains("REPORT: hook passed"), "{reply}");
}

/// The child's work settled, but its resume turn has not started when the
/// resume grace runs out. The parent's reply still waits on that turn, so a
/// restart must find the child and resume it, or the parent never hears.
#[tokio::test(start_paused = true)]
async fn a_deferred_reply_keeps_the_child_owed_a_resume_past_the_grace() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    pair.send(tasks(0)).await;
    pair.handled().await;
    advance(Duration::from_secs(60)).await;
    pair.send(tasks(0)).await;
    pair.handled().await;
    assert!(pair.replies.try_recv().is_err(), "the reply still waits");
    assert_eq!(pair.wait_status().await, "armed");

    let pool = &pair.app.write_pool;
    let recorded: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM agent_background_work WHERE session_id = ?")
            .bind(pair.child)
            .fetch_one(pool)
            .await
            .unwrap();
    assert_eq!(recorded, 1, "a restart must find the child");
    assert!(crate::domain::restart_continuations::capture_cut_off_turn(pool, pair.child).await);
    let kind: String =
        sqlx::query_scalar("SELECT kind FROM restart_continuations WHERE session_id = ?")
            .bind(pair.child)
            .fetch_one(pool)
            .await
            .unwrap();
    assert_eq!(kind, "background");
}

#[tokio::test(start_paused = true)]
async fn scheduled_wakeup_relays_its_report() {
    let _clock = freeze_paused_clock();
    assert_timer_reply(135).await;
    assert_timer_reply(75).await;
}

async fn assert_timer_reply(elapsed: u64) {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    let wakeup = ScheduledWakeup::Scheduled {
        tool_use_id: "timer".into(),
        earliest_in: Duration::from_secs(60),
        due_in: Duration::from_secs(120),
    };
    pair.send(tasks(0).with_scheduled_wakeup(Some(wakeup)))
        .await;
    pair.finish("waiting for timer").await;
    assert_eq!(pair.wait_status().await, "armed");
    advance(Duration::from_secs(elapsed)).await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("awake and done").await;
    assert!(pair.reply().contains("awake and done"));
}

#[tokio::test]
async fn new_prompt_cannot_answer_an_older_deferred_request() {
    let mut pair = Pair::new("spawn").await;
    pair.launch().await;
    let next = pair.request("message").await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("different report").await;
    let first = pair.reply();
    assert!(first.contains(r#"status="waiting" link="spawned" request-message-id="1""#));
    assert!(first.contains("waiting for hook") && !first.contains("different report"));
    let second = pair.reply();
    assert!(second.contains(&format!(
        r#"status="completed" link="messaged" request-message-id="{next}""#
    )));
    assert!(second.contains("different report"));
    assert!(pair.replies.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn stopped_wake_turn_leaves_wait_armed_for_later_guidance() {
    use crate::domain::ws_session::runtime::prompt::runtime_hold_registry;

    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.frame("message").await;
    // Past the drain grace, only the deferred reply can still pin the runtime.
    advance(Duration::from_secs(11)).await;
    assert!(runtime_hold_registry::sessions_holding_background_work().contains(&pair.child));
    let (viewer, _inbox) = mpsc::unbounded_channel();
    pair.app
        .ws_feature_senders
        .register(pair.child, viewer)
        .await;
    stop_session(&pair.app, Some(&pair.sessions), pair.child)
        .await
        .unwrap();
    assert!(!runtime_hold_registry::sessions_holding_background_work().contains(&pair.child));
    assert_eq!(pair.wait_status().await, "armed");
    pair.send(result_event()).await;
    assert_eq!(pair.frame("ended").await["reason"], "turn_interrupted");
    advance(Duration::from_secs(7201)).await;
    assert_eq!(pair.wait_status().await, "armed");
    pair.app
        .active_turns
        .begin_turn(pair.child, &pair.sessions)
        .await;
    pair.send(message_start("sonnet")).await;
    pair.finish("resumed with guidance").await;
    assert!(pair.reply().contains("resumed with guidance"));
    assert!(pair.replies.try_recv().is_err());
}

#[tokio::test]
async fn archived_child_reports_failure_once() {
    use crate::domain::features::{
        archive::Archiver, archive_cleanup::runner::archive_with_cleanup, models::ArchiveRequest,
    };
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    archive_with_cleanup(
        &pair.service.projects_context(),
        pair.child,
        &ArchiveRequest::default(),
        Archiver::User,
    )
    .await
    .unwrap();
    let received = timeout(Duration::from_secs(8), pair.replies.recv())
        .await
        .unwrap()
        .unwrap();
    let reply = received.as_str().unwrap();
    assert!(reply.contains(r#"status="failed""#) && reply.contains("archived"));
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("too late").await;
    assert!(pair.replies.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn task_drained_mid_turn_does_not_finalize_on_grace_expiry() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(1)).await;
    pair.send(tasks(0)).await;
    pair.finish("queued notice").await;
    advance(Duration::from_secs(45)).await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("late notification").await;
    assert!(pair.reply().contains("late notification"));
    assert!(pair.replies.try_recv().is_err());
}

#[tokio::test]
async fn failed_wake_never_reports_partial_text_as_success() {
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.text("not finished").await;
    pair.send(result_event().with_result_error(Some(RuntimeResultError {
        code: "ERROR_DURING_EXECUTION".into(),
        message: "provider failed".into(),
    })))
    .await;
    pair.frame("error").await;
    pair.frame("mcp_servers").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="failed""#) && reply.contains("provider failed"));
    assert!(!reply.contains("not finished"));
}

#[tokio::test]
async fn an_empty_wake_turn_relays_the_texts_written_before_it() {
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.send(result_event()).await;
    pair.frame("mcp_servers").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#));
    assert!(reply.contains("\nwaiting for hook\n"));
}

#[tokio::test]
async fn turn_result_does_not_consume_a_prompt_still_being_dispatched() {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.text("first report").await;
    pair.frame("message").await;
    pair.frame("message").await;
    let next = pair.arm("message").await;
    sqlx::query(
        "INSERT INTO agent_message_dispatches (message_id, status, await_reply)
                 VALUES (?, 'dispatching', 1)",
    )
    .bind(next)
    .execute(&pair.app.write_pool)
    .await
    .unwrap();
    sqlx::query("UPDATE agent_messages SET delivery_state = 'pending_agent' WHERE id = ?")
        .bind(next)
        .execute(&pair.app.write_pool)
        .await
        .unwrap();
    pair.send(result_event()).await;
    pair.frame("mcp_servers").await;
    assert!(pair.reply().contains("first report"));
    assert!(pair.replies.try_recv().is_err());
    pair.app
        .active_turns
        .begin_turn(pair.child, &pair.sessions)
        .await;
    pair.send(message_start("sonnet")).await;
    pair.finish("second report").await;
    let reply = pair.reply();
    assert!(reply.contains(&format!(r#"request-message-id="{next}""#)));
    assert!(reply.contains("second report"));
}

#[tokio::test]
async fn a_steer_keeps_the_grouped_merge_follow_working() {
    let mut pair = Pair::new("spawn").await;
    sqlx::query("INSERT INTO agent_spawn_merge_follows (responder_session_id, requester_session_id, base_branch)
                 VALUES (?, ?, 'main')")
        .bind(pair.child).bind(PARENT).execute(&pair.app.write_pool).await.unwrap();
    pair.launch().await;
    pair.request("message").await;
    pair.send(message_start("sonnet")).await;
    pair.finish("still working on the next step").await;
    assert!(pair.replies.try_recv().is_err());
    let status: String = sqlx::query_scalar("SELECT status FROM agent_spawn_merge_follows")
        .fetch_one(&pair.app.write_pool)
        .await
        .unwrap();
    assert_eq!(status, "working");
    let armed: i64 =
        sqlx::query_scalar("SELECT count(*) FROM agent_session_reply_waits WHERE status = 'armed'")
            .fetch_one(&pair.app.write_pool)
            .await
            .unwrap();
    assert_eq!(armed, 2);
}

#[tokio::test]
async fn a_clean_close_returns_only_a_partial_update() {
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    drop(pair.events);
    let response = recv_bounded(&mut pair.replies).await.unwrap();
    let reply = response.as_str().unwrap();
    assert!(reply.contains(r#"status="waiting""#) && reply.contains("runtime closed"));
    assert!(reply.contains("waiting for hook"));
}

/// R3 (session 4668): a full report, then a short line from the wake turn
/// its background reviews started. Both reach the parent, in order.
#[tokio::test]
async fn a_report_and_the_line_of_a_later_wake_turn_both_reach_the_parent() {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(2)).await;
    pair.finish("FULL-REPORT").await;
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("Nothing new, waiting for your go").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#));
    assert!(reply.contains("\nFULL-REPORT\n\n---\n\nNothing new, waiting for your go\n"));
}

/// The reply holds every top-level text of the turn, its narration
/// between tool calls included, not only the last one.
#[tokio::test]
async fn every_text_of_the_turn_reaches_the_parent() {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.text("Let me read the failing test.").await;
    pair.finish("REPORT: fixed").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#));
    assert!(
        reply.contains("\nLet me read the failing test.\n\n---\n\nREPORT: fixed\n"),
        "{reply}"
    );
}

/// LATE-REPORT (QA of R3): a job of an earlier turn defers the answer to a
/// new message; the answer and the text of the wake turn both reach the
/// parent, and nothing written before the message does.
#[tokio::test]
async fn a_deferred_answer_keeps_its_text_and_adds_the_wake_turn_text() {
    let mut pair = Pair::start(None).await;
    pair.app
        .active_turns
        .begin_turn(pair.child, &pair.sessions)
        .await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(1)).await;
    pair.finish("EARLIER-WORK").await;
    pair.request("message").await;
    pair.send(message_start("sonnet")).await;
    pair.finish("SECOND-ANSWER").await;
    assert!(pair.replies.try_recv().is_err(), "the job still runs");
    pair.send(tasks(0)).await;
    pair.send(message_start("sonnet")).await;
    pair.finish("LATE-REPORT").await;
    let reply = pair.reply();
    assert!(
        reply.contains("\nSECOND-ANSWER\n\n---\n\nLATE-REPORT\n"),
        "{reply}"
    );
    assert!(!reply.contains("EARLIER-WORK"));
}

/// Sessions 4667, 4668, C2 (4675) and the QA child (4678): a command moved to
/// the background settles while a foreground step of the same turn runs, and
/// the turn takes its notice in. No turn follows, so the answer goes as soon
/// as the turn ends.
#[tokio::test]
async fn a_notice_the_turn_took_in_replies_when_the_turn_ends() {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(1)).await;
    pair.send(tasks(0)).await;
    pair.send(RuntimeEvent::background_notice_signal(1)).await;
    pair.finish("hook passed, committed").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#));
    assert!(reply.contains("hook passed, committed"));
}

/// C1 (4674) and R4 (4673): a hook and the `Monitor` watching it, both in
/// the background. The hook's notice opens a wake turn and the monitor
/// settles during it, so that turn takes the monitor's notice in. No turn
/// follows: the report goes when the wake turn ends.
#[tokio::test]
async fn a_wake_turn_that_takes_in_the_last_notice_replies_when_it_ends() {
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(2)).await;
    pair.finish("hook running").await;
    assert_eq!(pair.wait_status().await, "armed");
    pair.send(tasks(1)).await;
    pair.send(RuntimeEvent::background_notice_signal(1)).await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(0)).await;
    pair.send(RuntimeEvent::background_notice_signal(1)).await;
    pair.finish("REPORT: 5 commits").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#), "{reply}");
    assert!(
        reply.contains("\nhook running\n\n---\n\nREPORT: 5 commits\n"),
        "{reply}"
    );
}

/// The reader missed how a settled task's notice reached the agent: the
/// answer still goes once the resume turn is overdue, long before the
/// two-hour ceiling, and as a complete answer.
#[tokio::test(start_paused = true)]
async fn a_resume_turn_that_never_comes_settles_the_reply_complete() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    pair.send(message_start("sonnet")).await;
    pair.send(tasks(1)).await;
    pair.send(tasks(0)).await;
    pair.finish("report before the notice").await;
    advance(Duration::from_secs(60)).await;
    pair.send(tasks(0)).await;
    pair.handled().await;
    assert!(
        pair.replies.try_recv().is_err(),
        "still within the deadline"
    );
    advance(Duration::from_secs(5 * 60)).await;
    pair.send(tasks(0)).await;
    let reply = recv_bounded(&mut pair.replies).await.unwrap();
    let reply = reply.as_str().unwrap();
    assert!(reply.contains(r#"status="completed""#), "{reply}");
    assert!(reply.contains("report before the notice"));
}

/// The notice opened the resume turn, which the provider has not announced
/// when the five minutes a missing resume turn gets have run out: the reply
/// waits for that turn's report instead of settling for the texts so far.
#[tokio::test(start_paused = true)]
async fn a_resume_turn_its_notice_opened_is_awaited_before_it_is_announced() {
    let _clock = freeze_paused_clock();
    let mut pair = Pair::new("message").await;
    pair.launch().await;
    pair.send(tasks(0)).await;
    pair.send(RuntimeEvent::background_notice_signal(1)).await;
    pair.handled().await;
    advance(Duration::from_secs(6 * 60)).await;
    pair.send(tasks(0)).await;
    pair.handled().await;
    assert!(
        pair.replies.try_recv().is_err(),
        "the resume turn is under way"
    );
    pair.send(message_start("sonnet")).await;
    pair.finish("REPORT: hook passed").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#), "{reply}");
    assert!(
        reply.contains("\nwaiting for hook\n\n---\n\nREPORT: hook passed\n"),
        "{reply}"
    );
}

/// A message steered into a running turn is answered by what the agent wrote
/// once it took the message in, not by the text it was still writing for its
/// earlier work.
#[tokio::test]
async fn a_steered_message_is_answered_from_the_point_the_agent_took_it_in() {
    let mut pair = Pair::start(None).await;
    pair.app
        .active_turns
        .begin_turn(pair.child, &pair.sessions)
        .await;
    pair.send(message_start("sonnet")).await;
    let request = pair.arm("message").await;
    pair.text("STILL-ON-EARLIER-WORK").await;
    let uuid: String = sqlx::query_scalar(
        "UPDATE agent_messages SET message_uuid = lower(hex(randomblob(16)))
         WHERE id = ? RETURNING message_uuid",
    )
    .bind(request)
    .fetch_one(&pair.app.write_pool)
    .await
    .unwrap();
    pair.send(RuntimeEvent::prompt_received_event(uuid)).await;
    pair.finish("STEERED-ANSWER").await;
    let reply = pair.reply();
    assert!(reply.contains(r#"status="completed""#), "{reply}");
    assert!(reply.contains("\nSTEERED-ANSWER\n"), "{reply}");
    assert!(!reply.contains("STILL-ON-EARLIER-WORK"), "{reply}");
}
