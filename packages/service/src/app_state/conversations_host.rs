//! What the rest of the service does for a conversation, which knows neither
//! the agents waiting for its answer, nor the usage limits, nor the other
//! machines.

use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;

use crate::app_state::AppState;
use crate::domain::agents::adapter::QuotaSnapshot;
use crate::domain::agents::orchestration_skills::SkillMachines;
use crate::domain::mcp::control::reply_wait;
use crate::domain::mcp::control::{gate_notify, message_queue};
use crate::domain::mcp::control_grant::{McpControlGrant, McpControlServer};
use crate::domain::mesh::directory;
use crate::domain::prompt_queue::store::QueueRow;
use crate::domain::quotas;
use crate::domain::telemetry::{self, models::TurnSummary};
use crate::error::AppError;
use cadencr_conversations::host::{
    ConversationsHost, EndedTurn, McpAccess, OwedReplies, TurnOutcome,
};
use cadencr_conversations::state::ConversationsContext;

impl AppState {
    /// The conversations, with this service to act on what they decide.
    pub fn conversations_context(&self) -> ConversationsContext {
        ConversationsContext::new(self.conversations.clone(), Arc::new(self.clone()))
    }
}

#[async_trait]
impl ConversationsHost for AppState {
    async fn owed_replies(&self, session_id: i64) -> Result<Box<dyn OwedReplies>, AppError> {
        reply_wait::owed_replies(self.mcp_control_context(), session_id).await
    }

    async fn user_stopped(&self, session_id: i64) {
        reply_wait::report_user_stop(&self.mcp_control_context(), session_id).await;
    }

    async fn gate_stopped(&self, session_id: i64) {
        reply_wait::report_gate_stop(&self.mcp_control_context(), session_id).await;
    }

    fn gate_opened(&self, session_id: i64, payload: serde_json::Value) {
        gate_notify::spawn_gate_notification(self.mcp_control_context(), session_id, payload);
    }

    async fn deliver_agent_message(
        &self,
        feature_id: i64,
        message: &QueueRow,
        message_uuid: uuid::Uuid,
    ) -> Result<(), AppError> {
        message_queue::deliver(
            &self.mcp_control_context(),
            feature_id,
            message,
            message_uuid,
        )
        .await
    }

    async fn agent_message_failed(
        &self,
        feature_id: i64,
        message: &QueueRow,
        error: AppError,
    ) -> AppError {
        message_queue::report_failure(&self.mcp_control_context(), feature_id, message, error).await
    }

    async fn user_prompted(&self, session_id: i64, message_uuid: &str) -> Result<(), AppError> {
        quotas::user_took_over(&self.schedules, session_id, message_uuid).await
    }

    fn quota_updated(
        &self,
        provider: &str,
        profile: Option<&str>,
        update: &QuotaSnapshot,
    ) -> Result<(), AppError> {
        quotas::reported(&self.schedules, provider, profile, update)
    }

    fn turn_ended(&self, turn: EndedTurn) {
        quotas::after_turn(&self.schedules, &self.conversations, turn);
    }

    async fn count_turn(&self, outcome: TurnOutcome, provider: &str, seconds: u64) {
        telemetry::turn_completed(TurnSummary::new(outcome, provider, seconds)).await;
    }

    async fn skill_machines(
        &self,
        session_id: i64,
        target_id: &str,
    ) -> Result<SkillMachines, AppError> {
        directory::skill_machines(&self.read_pool, session_id, target_id).await
    }

    fn mcp_access(&self, feature_id: i64, session_id: i64) -> McpAccess {
        let grant = |server| {
            self.mcp.mint(McpControlGrant {
                server,
                feature_id,
                session_id,
            })
        };
        McpAccess {
            service_url: format!("http://127.0.0.1:{}", self.port),
            project_token: grant(McpControlServer::Project),
            workspace_token: grant(McpControlServer::Workspace),
        }
    }

    fn browser_access(&self, feature_id: i64) -> Result<Option<HashMap<String, String>>, String> {
        self.mcp.browser.access(feature_id)
    }
}

#[cfg(test)]
mod live_turns;

#[cfg(test)]
mod tests {
    use axum::http::{HeaderMap, HeaderName};

    use super::*;
    use crate::domain::mcp::control_grant::MCP_CONTROL_HEADER;
    use crate::domain::mcp::tools::browser_bridge_config::BrowserBridgeConfig;
    use crate::domain::prompt_queue::delivery::{drain_agent_messages_if_idle, drain_next_if_idle};
    use crate::domain::prompt_queue::store::{enqueue_agent_message, AGENT_MESSAGE_NOTE};
    use crate::shared::security::{BROWSER_BRIDGE_TOKEN_ENV, BROWSER_BRIDGE_URL_ENV};

    #[tokio::test]
    async fn an_agent_gets_its_own_tokens_never_the_services_secrets() {
        let state = AppState::with_pool(sqlx::SqlitePool::connect(":memory:").await.unwrap());
        assert!(state.browser_access(42).unwrap().is_none());

        let url = "http://127.0.0.1:4111/browser-bridge";
        let launch = uuid::Uuid::new_v4().to_string();
        state
            .mcp
            .browser
            .register(BrowserBridgeConfig::from_raw(url, &launch).unwrap())
            .unwrap();
        let env = state.browser_access(42).unwrap().unwrap();
        assert_eq!(env[BROWSER_BRIDGE_URL_ENV], url);
        assert!(!env[BROWSER_BRIDGE_TOKEN_ENV].contains(&launch));

        let access = state.mcp_access(42, 777);
        for (token, server) in [
            (&access.project_token, McpControlServer::Project),
            (&access.workspace_token, McpControlServer::Workspace),
        ] {
            let headers = HeaderMap::from_iter([(
                HeaderName::from_static(MCP_CONTROL_HEADER),
                token.parse().unwrap(),
            )]);
            let expected = McpControlGrant {
                server,
                feature_id: 42,
                session_id: 777,
            };
            assert_eq!(state.mcp.grant_of(&headers), Some(expected));
        }
    }

    /// Source session 777 (feature 42) queued a message for idle session 888
    /// (feature 43), whose provider is missing: every delivery fails.
    async fn queue_fixture() -> (sqlx::SqlitePool, AppState) {
        let pool = crate::shared::test_db::migrated_pool().await;
        for statement in [
            "INSERT INTO projects (id, name, path) VALUES (7, 'Proj', '/tmp/proj')",
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (42, 7, 'Source', 'active', 'ws-session'),
                    (43, 7, 'Target', 'active', 'ws-session')",
            "INSERT INTO agent_sessions (id, feature_id, agent_type, status, runtime_provider)
             VALUES (777, 42, 'session', 'completed', 'missing_provider'),
                    (888, 43, 'session', 'completed', 'missing_provider')",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        enqueue_agent_message(&pool, 888, 777, "Queued work item", uuid::Uuid::new_v4())
            .await
            .unwrap();
        (pool.clone(), AppState::with_pool(pool))
    }

    async fn statuses(pool: &sqlx::SqlitePool) -> Vec<String> {
        sqlx::query_scalar("SELECT status FROM agent_session_prompt_queue ORDER BY id")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn failed_cross_project_delivery_keeps_the_sender_and_tells_it() {
        let (pool, state) = queue_fixture().await;
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (8, 'Other', '/tmp/other')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE features SET project_id = 8 WHERE id = 43")
            .execute(&pool)
            .await
            .unwrap();

        let error = drain_next_if_idle(&state.conversations_context(), 888)
            .await
            .unwrap_err();

        assert!(error.to_string().contains("runtime adapter unavailable"));
        assert_eq!(statuses(&pool).await, ["error"]);
        let origin: (String, i64, i64, i64, String) = sqlx::query_as(
            "SELECT origin_kind, source_session_id, source_feature_id, source_project_id, note
             FROM agent_message_origins
             JOIN agent_messages ON agent_messages.id = agent_message_origins.message_id
             WHERE agent_messages.session_id = 888",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            origin,
            (
                "session_generated".into(),
                777,
                42,
                7,
                AGENT_MESSAGE_NOTE.into()
            )
        );
        let notification: (String, String) = sqlx::query_as(
            "SELECT content, note FROM agent_messages
             JOIN agent_message_origins ON agent_message_origins.message_id = agent_messages.id
             WHERE session_id = 777 AND content LIKE '<cadencr-delivery-error%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(notification.0.contains("queue-id=\"1\""));
        assert_eq!(notification.1, "queued session message delivery failure");
    }

    #[tokio::test]
    async fn a_failed_goal_of_its_own_does_not_prompt_the_session_again() {
        let (pool, state) = queue_fixture().await;
        sqlx::query("UPDATE agent_session_prompt_queue SET source_session_id = 888")
            .execute(&pool)
            .await
            .unwrap();
        drain_next_if_idle(&state.conversations_context(), 888)
            .await
            .unwrap_err();
        assert_eq!(statuses(&pool).await, ["error"]);
        let sent: Vec<String> = sqlx::query_scalar(
            "SELECT content FROM agent_messages WHERE message_type = 'user_message'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(sent, ["Queued work item"]);
    }

    #[tokio::test]
    async fn an_edited_message_is_delivered_as_sent_by_its_agent() {
        let (pool, state) = queue_fixture().await;
        crate::domain::prompt_queue::store::update_content(&pool, 888, 1, "Edited work item")
            .await
            .unwrap();

        drain_next_if_idle(&state.conversations_context(), 888)
            .await
            .unwrap_err();

        let delivered: (String, i64) = sqlx::query_as(
            "SELECT content, source_session_id FROM agent_messages
             JOIN agent_message_origins ON agent_message_origins.message_id = agent_messages.id
             WHERE agent_messages.session_id = 888",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(delivered, ("Edited work item".into(), 777));
    }

    #[tokio::test]
    async fn retried_row_dispatches_when_its_user_message_already_exists() {
        let (pool, state) = queue_fixture().await;
        // The first attempt persisted the message, then failed to dispatch.
        drain_next_if_idle(&state.conversations_context(), 888)
            .await
            .unwrap_err();
        sqlx::query("UPDATE agent_sessions SET status = 'completed' WHERE id = 888")
            .execute(&pool)
            .await
            .unwrap();

        let error =
            crate::domain::prompt_queue::delivery::send_now(&state.conversations_context(), 888, 1)
                .await
                .unwrap_err();

        assert!(error.to_string().contains("runtime adapter unavailable"));
        let status: String = sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = 888")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            status, "paused",
            "the missing-provider dispatch path proves the retry was attempted"
        );
        let copies: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages
             WHERE session_id = 888 AND content = 'Queued work item'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(copies, 1);
    }

    #[tokio::test]
    async fn one_failed_delivery_does_not_strand_later_pending_rows() {
        let (pool, state) = queue_fixture().await;
        enqueue_agent_message(&pool, 888, 777, "second", uuid::Uuid::new_v4())
            .await
            .unwrap();

        drain_agent_messages_if_idle(&state.conversations_context(), 888)
            .await
            .unwrap_err();

        assert_eq!(statuses(&pool).await, ["error", "error"]);
    }

    #[tokio::test]
    async fn a_failed_user_prompt_stops_the_drain() {
        let (pool, state) = queue_fixture().await;
        for content in ["first", "second"] {
            crate::domain::prompt_queue::store::enqueue(&pool, 888, content)
                .await
                .unwrap();
        }

        drain_next_if_idle(&state.conversations_context(), 888)
            .await
            .unwrap_err();

        // The user's prompts go first; the runtime refused the first one.
        assert_eq!(statuses(&pool).await, ["pending", "error", "pending"]);
    }

    #[tokio::test]
    async fn a_pending_gate_keeps_agent_messages_queued() {
        let (pool, state) = queue_fixture().await;
        sqlx::query(
            "UPDATE agent_sessions
             SET status = 'paused', pending_questions = '[{\"question\":\"Choose\"}]'
             WHERE id = 888",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(
            !drain_agent_messages_if_idle(&state.conversations_context(), 888)
                .await
                .unwrap()
        );

        assert_eq!(statuses(&pool).await, ["pending"]);
    }
}
