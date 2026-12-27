//! What a conversation needs from the rest of the service.
//!
//! A turn that ends may owe another agent its answer, spend an account's
//! limits or open a request its parent must hear of: work of domains this one
//! does not know. It asks for it here, and the service answers
//! (`app_state/conversations_host.rs`).

use std::collections::HashMap;
use std::fmt::Debug;

use async_trait::async_trait;

use crate::error::AppError;
use crate::prompt_queue::store::QueueRow;
use cadencr_agents::adapter::QuotaSnapshot;
use cadencr_agents::orchestration_skills::SkillMachines;

#[async_trait]
pub trait ConversationsHost: Send + Sync {
    /// Who waits for the answer of the turn that just ended, and where that
    /// answer stops. Taken before the session shows idle: a later request is
    /// not part of it.
    async fn owed_replies(&self, session_id: i64) -> Result<Box<dyn OwedReplies>, AppError>;

    /// The user stopped this session: whoever waits for its answer hears so.
    async fn user_stopped(&self, session_id: i64);

    /// Same, when closing the request the session waited on ended its turn.
    async fn gate_stopped(&self, session_id: i64);

    /// The session now waits for the user on the request `payload` describes.
    /// The agent that started it, if any, is told on the side.
    fn gate_opened(&self, session_id: i64, payload: serde_json::Value);

    /// Hand a queued message to the session's agent, in the name of the
    /// conversation that sent it.
    async fn deliver_agent_message(
        &self,
        feature_id: i64,
        message: &QueueRow,
        message_uuid: uuid::Uuid,
    ) -> Result<(), AppError>;

    /// Tell the conversation that sent `message` it was not delivered. Returns
    /// the error to keep with the message.
    async fn agent_message_failed(
        &self,
        feature_id: i64,
        message: &QueueRow,
        error: AppError,
    ) -> AppError;

    /// The user is sending `message_uuid` themselves: what was planned to
    /// resume this session gives way.
    async fn user_prompted(&self, session_id: i64, message_uuid: &str) -> Result<(), AppError>;

    /// The agent gave live figures about its account's usage limits.
    fn quota_updated(
        &self,
        provider: &str,
        profile: Option<&str>,
        update: &QuotaSnapshot,
    ) -> Result<(), AppError>;

    /// A turn ended, maybe on a spent limit. Checked on the side.
    fn turn_ended(&self, turn: EndedTurn);

    /// Count a finished turn in the anonymous usage figures, when the user
    /// agreed to them.
    async fn count_turn(&self, outcome: TurnOutcome, provider: &str, seconds: u64);

    /// This machine and the one a prompt names with `--machine`. The error,
    /// for an unknown one, lists those that exist.
    async fn skill_machines(
        &self,
        session_id: i64,
        target_id: &str,
    ) -> Result<SkillMachines, AppError>;

    /// How the MCP servers of this session call the service back.
    fn mcp_access(&self, feature_id: i64, session_id: i64) -> McpAccess;

    /// The environment giving an agent's browser tools this conversation's
    /// tabs, and only them; `None` without a desktop app.
    fn browser_access(&self, feature_id: i64) -> Result<Option<HashMap<String, String>>, String>;
}

/// The answer a finished turn owes. Dropping it leaves every wait armed.
#[async_trait]
pub trait OwedReplies: Debug + Send + Sync {
    /// Whether someone waits for this turn.
    fn is_awaited(&self) -> bool;

    async fn complete(self: Box<Self>) -> Result<(), AppError>;

    async fn failed(self: Box<Self>, reason: &str) -> Result<(), AppError>;

    /// Answer with what the agent wrote so far: background work it waited for
    /// is not over.
    async fn waiting(self: Box<Self>, reason: Waiting) -> Result<(), AppError>;
}

/// Why an answer leaves before the agent's background work is over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Waiting {
    Timeout,
    NewPrompt,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnOutcome {
    Completed,
    Failed,
    Interrupted,
}

/// A turn that ended, and the account it ran on.
pub struct EndedTurn {
    pub provider: String,
    pub profile: Option<String>,
    pub feature_id: i64,
    pub session_id: i64,
    /// The provider's error code (possibly unnamed) when the turn failed.
    pub failure: Option<Option<String>>,
}

/// Where a session's MCP servers reach the service, and the token of each:
/// one token speaks for one session, on one server's routes.
pub struct McpAccess {
    pub service_url: String,
    pub project_token: String,
    pub workspace_token: String,
}

#[cfg(any(test, feature = "test-support"))]
pub mod test_support {
    use std::sync::{Arc, Mutex};

    use super::*;

    /// A service where nothing else runs: no usage limit, no other machine, no
    /// desktop app. It notes what the conversations tell it, by session.
    #[derive(Clone, Default)]
    pub struct QuietHost {
        /// Somebody waits for what every session answers.
        awaited: bool,
        told: Arc<Mutex<Vec<(&'static str, i64)>>>,
    }

    impl QuietHost {
        pub fn awaiting_replies() -> Self {
            Self {
                awaited: true,
                ..Self::default()
            }
        }

        fn note(&self, what: &'static str, session_id: i64) {
            self.told.lock().unwrap().push((what, session_id));
        }

        pub fn heard(&self, what: &str, session_id: i64) -> bool {
            self.told.lock().unwrap().contains(&(what, session_id))
        }

        /// Wait for what a turn tells once it ended.
        pub async fn hears(&self, what: &str, session_id: i64) {
            tokio::time::timeout(std::time::Duration::from_secs(5), async {
                while !self.heard(what, session_id) {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap_or_else(|_| panic!("session {session_id} never told {what}"));
        }
    }

    #[async_trait]
    impl ConversationsHost for QuietHost {
        async fn owed_replies(&self, session_id: i64) -> Result<Box<dyn OwedReplies>, AppError> {
            Ok(Box::new(Owed {
                session_id,
                host: self.clone(),
            }))
        }

        async fn user_stopped(&self, session_id: i64) {
            self.note("user_stopped", session_id);
        }

        async fn gate_stopped(&self, session_id: i64) {
            self.note("gate_stopped", session_id);
        }

        fn gate_opened(&self, _: i64, _: serde_json::Value) {}

        async fn deliver_agent_message(
            &self,
            _: i64,
            _: &QueueRow,
            _: uuid::Uuid,
        ) -> Result<(), AppError> {
            Ok(())
        }

        async fn agent_message_failed(&self, _: i64, _: &QueueRow, error: AppError) -> AppError {
            error
        }

        async fn user_prompted(&self, session_id: i64, _: &str) -> Result<(), AppError> {
            self.note("user_prompted", session_id);
            Ok(())
        }

        fn quota_updated(
            &self,
            _: &str,
            _: Option<&str>,
            _: &QuotaSnapshot,
        ) -> Result<(), AppError> {
            Ok(())
        }

        fn turn_ended(&self, _: EndedTurn) {}

        async fn count_turn(&self, _: TurnOutcome, _: &str, _: u64) {}

        async fn skill_machines(&self, _: i64, _: &str) -> Result<SkillMachines, AppError> {
            Err(AppError::internal("no other machine in this test"))
        }

        fn mcp_access(&self, _: i64, _: i64) -> McpAccess {
            McpAccess {
                service_url: "http://127.0.0.1:0".to_string(),
                project_token: "project".to_string(),
                workspace_token: "workspace".to_string(),
            }
        }

        fn browser_access(&self, _: i64) -> Result<Option<HashMap<String, String>>, String> {
            Ok(None)
        }
    }

    struct Owed {
        session_id: i64,
        host: QuietHost,
    }

    impl std::fmt::Debug for Owed {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "owed by session {}", self.session_id)
        }
    }

    #[async_trait]
    impl OwedReplies for Owed {
        fn is_awaited(&self) -> bool {
            self.host.awaited
        }

        async fn complete(self: Box<Self>) -> Result<(), AppError> {
            self.host.note("replied", self.session_id);
            Ok(())
        }

        async fn failed(self: Box<Self>, _: &str) -> Result<(), AppError> {
            self.host.note("reply_failed", self.session_id);
            Ok(())
        }

        async fn waiting(self: Box<Self>, _: Waiting) -> Result<(), AppError> {
            self.host.note("reply_waiting", self.session_id);
            Ok(())
        }
    }
}
