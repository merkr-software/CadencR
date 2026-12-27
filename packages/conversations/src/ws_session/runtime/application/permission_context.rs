use sqlx::SqlitePool;

use super::super::turns::ActiveTurnRegistry;
use crate::gate_registry::GateRegistry;
use crate::session_status::SessionStatusBroadcaster;
use crate::ws_session::sender_registry::WsFeatureSenderRegistry;
use cadencr_projects::feature_events::FeatureEventBroadcaster;

/// Capabilities used by a permission response, supplied by its transport boundary.
/// The borrowed handles preserve the live registries and their runtime identity.
#[derive(bon::Builder)]
pub struct PermissionContext<'a> {
    pub read_pool: &'a SqlitePool,
    pub write_pool: &'a SqlitePool,
    pub pending_gates: &'a GateRegistry,
    pub active_turns: &'a ActiveTurnRegistry,
    pub session_status: &'a SessionStatusBroadcaster,
    pub feature_senders: &'a WsFeatureSenderRegistry,
    pub feature_events: &'a FeatureEventBroadcaster,
    /// Lets a plan or a question whose runtime is gone be answered with a new
    /// turn (see `restored_plan`, `restored_question`); without it they
    /// cannot be answered.
    pub app_state: Option<&'a crate::state::ConversationsContext>,
}

impl PermissionContext<'_> {
    pub fn answer_messages(&self) -> PermissionMessageContext<'_> {
        PermissionMessageContext {
            pool: self.write_pool,
            feature_senders: self.feature_senders,
            feature_events: self.feature_events,
        }
    }
}

/// Persistence and delivery needed only when a permission response contains an answer.
pub struct PermissionMessageContext<'a> {
    pub(super) pool: &'a SqlitePool,
    pub(super) feature_senders: &'a WsFeatureSenderRegistry,
    pub(super) feature_events: &'a FeatureEventBroadcaster,
}
