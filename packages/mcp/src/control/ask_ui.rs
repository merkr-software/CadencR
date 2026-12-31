//! `project_ask_ui`, answered by the service: show the user the agent's
//! `cadencr-ui` widget and hold the control request open until they answer,
//! the agent's turn ends or the ask times out.
//!
//! The session shows a question gate carrying the ask's request id while it
//! waits. Nothing is persisted and the provider permission bridges are not
//! involved: the desktop lists the asks (`GET /api/features/{id}/ui-asks`)
//! and answers one over REST.

use std::time::Duration;

use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;

use super::schedule_scope::require_conversation;
use super::scope::resolve_session_scope;
use crate::error::AppError;
use crate::state::McpControlContext;
use cadencr_agents::builtin_mcp::UI_ASK_TIMEOUT;
use cadencr_conversations::session_status::{AgentStatus, PendingKind, SessionStatusBroadcaster};
use cadencr_conversations::ui_asks::{
    normalize_title, validate_spec, wait_for_answer, NewUiAsk, UiAskResult, UiAskTicket,
};

#[derive(Debug, Deserialize)]
pub(super) struct AskUiRequest {
    source_feature_id: i64,
    source_session_id: i64,
    #[serde(default)]
    title: Option<String>,
    spec: serde_json::Value,
}

pub(super) async fn ask_ui_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<AskUiRequest>,
) -> Result<Json<UiAskResult>, AppError> {
    ask_ui(&state, body, UI_ASK_TIMEOUT).await.map(Json)
}

async fn ask_ui(
    state: &McpControlContext,
    body: AskUiRequest,
    timeout: Duration,
) -> Result<UiAskResult, AppError> {
    validate_spec(&body.spec).map_err(invalid_ask)?;
    let title = normalize_title(body.title.as_deref()).map_err(invalid_ask)?;
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    require_conversation(&source, body.source_feature_id)?;
    // Subscribed before the gate shows, so a turn ending at once is seen.
    let status = state.conversations.session_status_tx.subscribe();
    let (ticket, answer) = state.conversations.ui_asks.register(NewUiAsk {
        session_id: source.session_id,
        feature_id: source.feature_id,
        title,
        spec: body.spec,
    });
    let gate = ShownGate::show()
        .status(state.conversations.session_status_tx.clone())
        .ticket(ticket)
        .session_id(source.session_id)
        .feature_id(source.feature_id)
        .call();
    let result = wait_for_answer(
        answer,
        status,
        &state.conversations.session_status_tx,
        source.session_id,
        timeout,
    )
    .await;
    drop(gate);
    Ok(result)
}

fn invalid_ask(message: String) -> AppError {
    AppError::coded(StatusCode::BAD_REQUEST, "INVALID_UI_ASK", message)
}

/// The ask as the session shows it. Dropping it, when the wait ends or when
/// the request is abandoned (the agent's tool call was cancelled), withdraws
/// the ask and takes the gate down.
struct ShownGate {
    status: SessionStatusBroadcaster,
    ticket: UiAskTicket,
    session_id: i64,
    feature_id: i64,
}

#[bon::bon]
impl ShownGate {
    #[builder]
    fn show(
        status: SessionStatusBroadcaster,
        ticket: UiAskTicket,
        session_id: i64,
        feature_id: i64,
    ) -> Self {
        status.broadcast_gate(
            session_id,
            feature_id,
            PendingKind::Question,
            ticket.request_id().to_string(),
        );
        Self {
            status,
            ticket,
            session_id,
            feature_id,
        }
    }
}

impl Drop for ShownGate {
    fn drop(&mut self) {
        // Withdrawn first: a client refetching on the status event below no
        // longer lists it.
        let next = self.ticket.withdraw_for_next();
        // Only while the session still shows this ask: a turn that ended
        // (Stop) stays idle, and a newer gate stays shown. An older ask of
        // the session that still waits (parallel calls, sub-agents) shows
        // again; otherwise the session is back to working.
        self.status.broadcast_gate_dismissed(
            self.session_id,
            self.feature_id,
            self.ticket.request_id(),
            AgentStatus::Agent,
            next.map(|request_id| (PendingKind::Question, request_id)),
        );
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use super::{ask_ui, AskUiRequest};
    use crate::state::McpControlContext;
    use cadencr_conversations::session_status::{AgentStatus, PendingKind};
    use cadencr_conversations::ui_asks::{UiAskCancelReason, UiAskResult};

    async fn state() -> McpControlContext {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(
            r#"
            CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active');
            CREATE TABLE agent_sessions (id INTEGER PRIMARY KEY, feature_id INTEGER NOT NULL, status TEXT NOT NULL,
                pending_permission TEXT, pending_questions TEXT);
            INSERT INTO features (id, project_id, title) VALUES (42, 7, 'Source');
            INSERT INTO agent_sessions (id, feature_id, status) VALUES (777, 42, 'running');
            "#,
        )
        .execute(&pool)
        .await
        .unwrap();
        McpControlContext::quiet(pool)
    }

    fn request(feature_id: i64, spec: serde_json::Value) -> AskUiRequest {
        AskUiRequest {
            source_feature_id: feature_id,
            source_session_id: 777,
            title: Some("  Pick an engine ".into()),
            spec,
        }
    }

    fn spec() -> serde_json::Value {
        json!({ "root": "main", "elements": { "main": { "type": "Text", "props": { "text": "hi" }, "children": [] } } })
    }

    /// The asks once `count` are listed, oldest first, polled while `ask_ui`
    /// runs beside it.
    async fn listed_request_ids(state: &McpControlContext, count: usize) -> Vec<String> {
        for _ in 0..200 {
            let listed = state.conversations.ui_asks.pending_for_feature(42);
            if listed.len() == count {
                return listed.into_iter().map(|ask| ask.request_id).collect();
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("{count} asks were never listed");
    }

    async fn listed_request_id(state: &McpControlContext) -> String {
        listed_request_ids(state, 1).await.remove(0)
    }

    fn spawn_ask(
        state: &McpControlContext,
    ) -> tokio::task::JoinHandle<Result<UiAskResult, crate::error::AppError>> {
        let state = state.clone();
        tokio::spawn(
            async move { ask_ui(&state, request(42, spec()), Duration::from_secs(60)).await },
        )
    }

    fn shown_request_id(state: &McpControlContext) -> (AgentStatus, Option<String>) {
        let shown = &state.conversations.session_status_tx.snapshot().states["777"];
        (shown.status, shown.request_id.clone())
    }

    #[tokio::test]
    async fn the_users_answer_returns_and_takes_the_gate_down() {
        let state = state().await;
        state
            .conversations
            .session_status_tx
            .broadcast_running(777, 42);
        let waiting = tokio::spawn({
            let state = state.clone();
            async move { ask_ui(&state, request(42, spec()), Duration::from_secs(60)).await }
        });
        let request_id = listed_request_id(&state).await;
        let shown = &state.conversations.session_status_tx.snapshot().states["777"];
        assert_eq!(shown.status, AgentStatus::Question);
        assert_eq!(shown.kind, Some(PendingKind::Question));
        assert_eq!(shown.request_id.as_deref(), Some(request_id.as_str()));
        assert_eq!(
            state.conversations.ui_asks.pending_for_feature(42)[0]
                .title
                .as_deref(),
            Some("Pick an engine")
        );

        let answer = UiAskResult::Submitted {
            button: None,
            values: Some(serde_json::json!({ "engine": "sqlite" })),
        };
        state
            .conversations
            .ui_asks
            .answer(42, &request_id, answer.clone())
            .unwrap();

        assert_eq!(waiting.await.unwrap().unwrap(), answer);
        assert_eq!(
            state.conversations.session_status_tx.snapshot().states["777"].status,
            AgentStatus::Agent
        );
        assert!(state
            .conversations
            .ui_asks
            .pending_for_feature(42)
            .is_empty());
    }

    /// Parallel calls (or sub-agents) wait on several asks in one session:
    /// closing the one shown shows the oldest still waiting, never none.
    #[tokio::test]
    async fn closing_the_shown_ask_shows_the_oldest_still_waiting() {
        let state = state().await;
        state
            .conversations
            .session_status_tx
            .broadcast_running(777, 42);
        let oldest_call = spawn_ask(&state);
        let oldest = listed_request_id(&state).await;
        let middle_call = spawn_ask(&state);
        let middle = listed_request_ids(&state, 2).await.remove(1);
        let newest_call = spawn_ask(&state);
        let newest = listed_request_ids(&state, 3).await.remove(2);
        let question = |request_id: &str| (AgentStatus::Question, Some(request_id.to_string()));
        assert_eq!(shown_request_id(&state), question(&newest));
        let answer = UiAskResult::Submitted {
            button: None,
            values: None,
        };

        // An ask the session does not show closes without changing it.
        state
            .conversations
            .ui_asks
            .answer(42, &oldest, answer.clone())
            .unwrap();
        assert_eq!(oldest_call.await.unwrap().unwrap(), answer);
        assert_eq!(shown_request_id(&state), question(&newest));

        state
            .conversations
            .ui_asks
            .answer(42, &newest, answer.clone())
            .unwrap();
        assert_eq!(newest_call.await.unwrap().unwrap(), answer);
        assert_eq!(shown_request_id(&state), question(&middle));

        state
            .conversations
            .ui_asks
            .answer(42, &middle, answer.clone())
            .unwrap();
        assert_eq!(middle_call.await.unwrap().unwrap(), answer);
        assert_eq!(shown_request_id(&state), (AgentStatus::Agent, None));
    }

    #[tokio::test]
    async fn a_stopped_turn_interrupts_the_ask_and_stays_idle() {
        let state = state().await;
        state
            .conversations
            .session_status_tx
            .broadcast_running(777, 42);
        let waiting = tokio::spawn({
            let state = state.clone();
            async move { ask_ui(&state, request(42, spec()), Duration::from_secs(60)).await }
        });
        listed_request_id(&state).await;

        state
            .conversations
            .session_status_tx
            .broadcast(777, 42, AgentStatus::Idle, None);

        assert_eq!(
            waiting.await.unwrap().unwrap(),
            UiAskResult::cancelled(UiAskCancelReason::Interrupted)
        );
        assert!(!state
            .conversations
            .session_status_tx
            .snapshot()
            .states
            .contains_key("777"));
        assert!(state
            .conversations
            .ui_asks
            .pending_for_feature(42)
            .is_empty());
    }

    #[tokio::test]
    async fn an_unanswered_ask_times_out_back_to_working() {
        let state = state().await;
        state
            .conversations
            .session_status_tx
            .broadcast_running(777, 42);

        let result = ask_ui(&state, request(42, spec()), Duration::from_millis(20))
            .await
            .unwrap();

        assert_eq!(result, UiAskResult::cancelled(UiAskCancelReason::Timeout));
        assert_eq!(
            state.conversations.session_status_tx.snapshot().states["777"].status,
            AgentStatus::Agent
        );
        assert!(state
            .conversations
            .ui_asks
            .pending_for_feature(42)
            .is_empty());
    }

    #[tokio::test]
    async fn an_abandoned_request_withdraws_the_ask() {
        let state = state().await;
        state
            .conversations
            .session_status_tx
            .broadcast_running(777, 42);
        let waiting = tokio::spawn({
            let state = state.clone();
            async move { ask_ui(&state, request(42, spec()), Duration::from_secs(60)).await }
        });
        listed_request_id(&state).await;

        waiting.abort();
        assert!(waiting.await.unwrap_err().is_cancelled());

        assert!(state
            .conversations
            .ui_asks
            .pending_for_feature(42)
            .is_empty());
        assert_eq!(
            state.conversations.session_status_tx.snapshot().states["777"].status,
            AgentStatus::Agent
        );
    }

    #[tokio::test]
    async fn invalid_or_foreign_asks_are_refused_before_showing() {
        let state = state().await;

        let invalid = ask_ui(
            &state,
            request(42, json!({ "root": "main" })),
            Duration::from_secs(1),
        )
        .await
        .unwrap_err();
        assert_eq!(invalid.code(), "INVALID_UI_ASK");
        let foreign = ask_ui(&state, request(43, spec()), Duration::from_secs(1))
            .await
            .unwrap_err();
        assert_eq!(foreign.code(), "BAD_REQUEST");
        assert!(state
            .conversations
            .session_status_tx
            .snapshot()
            .states
            .is_empty());
    }
}
