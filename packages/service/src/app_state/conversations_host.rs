//! What the rest of the service does for a conversation, which knows neither
//! the agents waiting for its answer, nor the usage limits, nor the other
//! machines.

use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;

use crate::app_state::AppState;
use crate::domain::agents::adapter::QuotaSnapshot;
use crate::domain::agents::orchestration_skills::SkillMachines;
use crate::domain::mcp::control::reply_wait::{self, TurnReplies};
use crate::domain::mcp::control::{gate_notify, message_queue};
use crate::domain::mcp::control_grant::{McpControlGrant, McpControlServer};
use crate::domain::mcp::tools::browser_bridge_scope::scoped_to_feature;
use crate::domain::mesh::directory;
use crate::domain::prompt_queue::store::QueueRow;
use crate::domain::quotas::{self, QuotaAccount};
use crate::domain::telemetry::{self, models::TurnSummary};
use crate::error::AppError;
use cadencr_conversations::host::{
    ConversationsHost, EndedTurn, McpAccess, OwedReplies, TurnOutcome, Waiting,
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
        Ok(Box::new(OwedByTurn {
            replies: TurnReplies::capture(&self.write_pool, session_id).await?,
            state: self.clone(),
        }))
    }

    async fn user_stopped(&self, session_id: i64) {
        reply_wait::report_user_stop(self, session_id).await;
    }

    async fn gate_stopped(&self, session_id: i64) {
        reply_wait::report_gate_stop(self, session_id).await;
    }

    fn gate_opened(&self, session_id: i64, payload: serde_json::Value) {
        gate_notify::spawn_gate_notification(self.clone(), session_id, payload);
    }

    async fn deliver_agent_message(
        &self,
        feature_id: i64,
        message: &QueueRow,
        message_uuid: uuid::Uuid,
    ) -> Result<(), AppError> {
        message_queue::deliver(self, feature_id, message, message_uuid).await
    }

    async fn agent_message_failed(
        &self,
        feature_id: i64,
        message: &QueueRow,
        error: AppError,
    ) -> AppError {
        message_queue::report_failure(self, feature_id, message, error).await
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
        let (account, _) = QuotaAccount::resolve(provider, profile)?;
        self.schedules.quotas.update(&account, update);
        Ok(())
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
            McpControlGrant {
                server,
                feature_id,
                session_id,
            }
            .mint(&self.mcp_control_secret)
        };
        McpAccess {
            service_url: format!("http://127.0.0.1:{}", self.port),
            project_token: grant(McpControlServer::Project),
            workspace_token: grant(McpControlServer::Workspace),
        }
    }

    fn browser_access(&self, feature_id: i64) -> Result<Option<HashMap<String, String>>, String> {
        let bridge = self.browser_bridge_config()?;
        // Never the desktop's launch token (see `browser_bridge_scope`).
        Ok(bridge.map(|bridge| HashMap::from(scoped_to_feature(&bridge, feature_id).as_env())))
    }
}

/// The replies of one finished turn, with the service that delivers them.
struct OwedByTurn {
    replies: TurnReplies,
    state: AppState,
}

impl std::fmt::Debug for OwedByTurn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.replies.fmt(f)
    }
}

#[async_trait]
impl OwedReplies for OwedByTurn {
    fn is_awaited(&self) -> bool {
        self.replies.is_awaited()
    }

    async fn complete(self: Box<Self>) -> Result<(), AppError> {
        self.replies.complete(&self.state).await
    }

    async fn failed(self: Box<Self>, reason: &str) -> Result<(), AppError> {
        self.replies.failed(&self.state, reason).await
    }

    async fn waiting(self: Box<Self>, reason: Waiting) -> Result<(), AppError> {
        self.replies.waiting(&self.state, reason).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state::BrowserBridgeConfig;
    use crate::domain::mcp::tools::browser_bridge_scope::feature_token;
    use crate::shared::security::{BROWSER_BRIDGE_TOKEN_ENV, BROWSER_BRIDGE_URL_ENV};

    #[tokio::test]
    async fn an_agent_gets_its_own_tokens_never_the_services_secrets() {
        let state = AppState::with_pool(sqlx::SqlitePool::connect(":memory:").await.unwrap());
        assert!(state.browser_access(42).unwrap().is_none());

        let url = "http://127.0.0.1:4111/browser-bridge";
        let launch = uuid::Uuid::new_v4().to_string();
        state
            .set_browser_bridge(BrowserBridgeConfig::from_raw(url, &launch).unwrap())
            .unwrap();
        let env = state.browser_access(42).unwrap().unwrap();
        assert_eq!(env[BROWSER_BRIDGE_URL_ENV], url);
        assert_eq!(env[BROWSER_BRIDGE_TOKEN_ENV], feature_token(&launch, 42));

        let access = state.mcp_access(42, 777);
        for (token, server) in [
            (&access.project_token, McpControlServer::Project),
            (&access.workspace_token, McpControlServer::Workspace),
        ] {
            let grant = McpControlGrant::verify(&state.mcp_control_secret, token);
            let expected = McpControlGrant {
                server,
                feature_id: 42,
                session_id: 777,
            };
            assert_eq!(grant, Some(expected));
        }
    }
}
