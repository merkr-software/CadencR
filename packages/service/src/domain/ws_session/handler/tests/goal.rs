//! The user's goal actions on a conversation whose agent runs.

use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tower::ServiceExt;

use super::support::*;
use crate::domain::agents::adapter::{
    GoalAction, GoalControl, GoalStatus, RuntimeGoal, WithdrawnInputs,
};
use crate::domain::goals::{record, routes::goals_router};

/// Takes goal changes, and records them beside the turns it is asked to stop.
struct GoalSession {
    calls: mpsc::UnboundedSender<&'static str>,
    message_rx: Option<RuntimeMessageRx>,
}

#[async_trait::async_trait]
impl AgentRuntimeSession for GoalSession {
    fn take_message_rx(&mut self) -> RuntimeMessageRx {
        self.message_rx.take().unwrap()
    }
    async fn session_id(&self) -> Option<String> {
        Some("thread".to_string())
    }
    async fn stream_input(&self, _: Value) -> Result<(), RuntimeError> {
        self.calls.send("prompt").unwrap();
        Ok(())
    }
    fn signals_prompt_submission(&self) -> bool {
        true
    }
    /// As a prompt of an ACP agent: answered at the end of its turn, which
    /// never comes here.
    async fn stream_input_with_delivery_order(
        &self,
        content: Value,
        _: Option<String>,
        _: &mut Option<tokio::sync::OwnedMutexGuard<()>>,
        submitted: &mut Option<tokio::sync::oneshot::Sender<()>>,
    ) -> Result<(), RuntimeError> {
        self.stream_input(content).await?;
        submitted.take().unwrap().send(()).unwrap();
        std::future::pending().await
    }
    async fn withdraw_pending_inputs(&self, _: &[String]) -> WithdrawnInputs {
        WithdrawnInputs::default()
    }
    async fn interrupt(&self) -> Result<(), RuntimeError> {
        self.calls.send("interrupt").unwrap();
        Ok(())
    }
    async fn change_goal(&self, action: GoalAction) -> Result<Option<RuntimeGoal>, RuntimeError> {
        let (call, goal) = match action {
            GoalAction::Pause => ("pause", Some(goal(GoalStatus::Paused))),
            GoalAction::Stop => ("stop", None),
            GoalAction::Resume => unreachable!("a prompt resumes this one"),
        };
        self.calls.send(call).unwrap();
        Ok(goal)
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

fn goal(status: GoalStatus) -> RuntimeGoal {
    let stop = GoalControl::native(GoalAction::Stop);
    let first = match status {
        GoalStatus::Active => GoalControl::native(GoalAction::Pause),
        _ => GoalControl::prompt(GoalAction::Resume, "/goal resume"),
    };
    RuntimeGoal::builder("ship it", status)
        .controls(vec![first, stop])
        .build()
}

struct Fixture {
    app_state: ConversationsContext,
    /// Holds the runtime, which the service finds through it.
    _sessions: SdkSessions,
    db_id: i64,
    calls: mpsc::UnboundedReceiver<&'static str>,
}

/// A running turn, in a conversation whose goal has `status`.
async fn fixture(status: GoalStatus) -> Fixture {
    let app_state = make_test_service_context().await;
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sessions: SdkSessions = Arc::new(Mutex::new(HashMap::new()));
    let session_id = init_session(&tx, &mut rx, &sessions, &app_state, 1).await;
    let db_id: i64 = session_id.parse().unwrap();
    let (calls_tx, calls) = mpsc::unbounded_channel();
    {
        let mut handles = sessions.lock().await;
        let (permission_tx, _permission_rx) = session_prompt::permission_response_channel();
        let (_message_tx, message_rx) = mpsc::channel(1);
        handles.get_mut(&db_id).unwrap().state = QueryState::Active {
            query: Arc::new(RwLock::new(Box::new(GoalSession {
                calls: calls_tx,
                message_rx: Some(message_rx),
            }))),
            permission_tx,
        };
    }
    app_state.active_turns.begin_turn(db_id, &sessions).await;
    app_state.session_status_tx.broadcast_running(db_id, 1);
    sqlx::query("UPDATE agent_sessions SET runtime_session_id = 'thread' WHERE id = ?")
        .bind(db_id)
        .execute(&app_state.write_pool)
        .await
        .unwrap();
    record(&app_state, db_id, "thread", Some(&goal(status)))
        .await
        .unwrap();
    Fixture {
        app_state,
        _sessions: sessions,
        db_id,
        calls,
    }
}

impl Fixture {
    async fn request(&self, method: &str, path: &str, body: String) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(format!("/api/sessions/{}/{path}", self.db_id))
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap();
        let router = goals_router().with_state(self.app_state.clone());
        let response = router.oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    async fn act(&self, action: &str) -> (StatusCode, Value) {
        let body = serde_json::json!({ "action": action }).to_string();
        self.request("POST", "goal/actions", body).await
    }

    async fn shown(&self) -> Value {
        self.request("GET", "goal", String::new()).await.1
    }

    fn calls(&mut self) -> Vec<&'static str> {
        std::iter::from_fn(|| self.calls.try_recv().ok()).collect()
    }
}

#[tokio::test]
async fn pausing_a_goal_also_ends_the_turn_working_on_it() {
    let mut fixture = fixture(GoalStatus::Active).await;
    assert_eq!(fixture.shown().await["status"], "active");

    let (status, _) = fixture.act("pause").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(fixture.calls(), ["pause", "interrupt"]);
    let shown = fixture.shown().await;
    assert_eq!(shown["status"], "paused");
    assert_eq!(shown["actions"], serde_json::json!(["resume", "stop"]));
}

/// The button must not wait for the turn it starts, nor leave a resume planned
/// for later that would start a second one.
#[tokio::test]
async fn resuming_a_goal_answers_once_the_agent_took_the_prompt() {
    let mut fixture = fixture(GoalStatus::Paused).await;
    let pool = fixture.app_state.write_pool.clone();
    sqlx::raw_sql(
        "INSERT INTO schedules (id, enabled, next_run_at) VALUES (5, 1, '2099-01-01T00:00:00Z');
         INSERT INTO quota_pauses (feature_id, schedule_id) VALUES (1, 5);",
    )
    .execute(&pool)
    .await
    .unwrap();

    let answered = tokio::time::timeout(Duration::from_secs(5), fixture.act("resume")).await;

    let (status, body) = answered.expect("the turn is not over");
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(fixture.calls(), ["prompt"]);
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM schedules")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[tokio::test]
async fn giving_up_a_goal_at_rest_leaves_the_users_own_turn_running() {
    let mut fixture = fixture(GoalStatus::Paused).await;

    let (status, _) = fixture.act("stop").await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(fixture.calls(), ["stop"]);
    assert_eq!(fixture.shown().await, Value::Null);
    let (status, body) = fixture.act("stop").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], "NO_GOAL");
}

#[tokio::test]
async fn an_action_the_provider_does_not_offer_is_refused() {
    let mut fixture = fixture(GoalStatus::Active).await;

    let (status, body) = fixture.act("resume").await;

    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], "GOAL_ACTION_UNAVAILABLE");
    assert!(fixture.calls().is_empty());
}
