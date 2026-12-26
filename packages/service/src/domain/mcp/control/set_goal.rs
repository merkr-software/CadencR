//! `project_set_goal`, answered by the service: the goal an agent sets for its
//! own conversation because the user asked it to.

use std::time::Instant;

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use super::audit::audited;
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::app_state::AppState;
use crate::domain::goals;
use crate::error::AppError;

pub(crate) const SET_GOAL_ENDPOINT: &str = "/internal/mcp/project/set-goal";

const TOOL: &str = "project_set_goal";

#[derive(Debug, Deserialize)]
pub(super) struct SetGoalRequest {
    source_feature_id: i64,
    source_session_id: i64,
    objective: String,
}

#[derive(Debug, Serialize)]
pub(super) struct SetGoalResponse {
    status: &'static str,
    next: &'static str,
}

pub(super) async fn set_goal_handler(
    State(state): State<AppState>,
    Json(body): Json<SetGoalRequest>,
) -> Result<Json<SetGoalResponse>, AppError> {
    let started_at = Instant::now();
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    let result = set(&state, &source, &body).await;
    audited(&state, TOOL, &source, result, started_at).await
}

async fn set(
    state: &AppState,
    source: &SessionScope,
    body: &SetGoalRequest,
) -> Result<SetGoalResponse, AppError> {
    require_conversation(source, body.source_feature_id)?;
    goals::queue_agent_goal(
        &state.conversations_context(),
        source.session_id,
        &body.objective,
    )
    .await?;
    Ok(SetGoalResponse {
        status: "starts_when_your_turn_ends",
        next: "End your turn now, in one short sentence. The goal then starts and you do the work.",
    })
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::json;

    use super::super::schedule_scope::test_support::{post, session};
    use super::*;
    use cadencr_conversations::test_support::fixture;

    #[tokio::test]
    async fn an_agent_sets_the_goal_of_its_own_conversation_only() {
        let (pool, _, feature) = fixture().await;
        let caller = session(&pool, feature).await;
        sqlx::query("UPDATE agent_sessions SET runtime_provider = 'claude_code' WHERE id = ?")
            .bind(caller)
            .execute(&pool)
            .await
            .unwrap();
        let state = AppState::with_pool(pool.clone());
        let call = |feature: i64| {
            json!({
                "source_feature_id": feature, "source_session_id": caller,
                "objective": "all tests pass"
            })
        };

        let (status, body) = post(state.clone(), SET_GOAL_ENDPOINT, call(feature + 1)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        let (status, body) = post(state, SET_GOAL_ENDPOINT, call(feature)).await;
        assert_eq!(status, StatusCode::OK, "{body}");

        let queued: Vec<(i64, String)> =
            sqlx::query_as("SELECT session_id, content FROM agent_session_prompt_queue")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(queued, [(caller, "/goal all tests pass".to_string())]);
        let audited: Vec<String> = sqlx::query_scalar(
            "SELECT status FROM mcp_tool_audit_log WHERE tool_name = 'project_set_goal' ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(audited, ["error", "ok"]);
    }
}
