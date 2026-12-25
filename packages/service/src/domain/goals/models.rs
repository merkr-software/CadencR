use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::agents::adapter::{GoalAction, GoalStatus, RuntimeGoal};

/// A conversation's goal as its provider last reported it. A figure the
/// provider did not give is null, not zero.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct SessionGoal {
    pub session_id: i64,
    pub objective: String,
    pub status: GoalStatus,
    pub tokens_used: Option<u64>,
    /// Null when the goal has no budget.
    pub token_budget: Option<u64>,
    pub time_used_seconds: Option<u64>,
    /// Why it stands where it does, in the provider's words.
    pub note: Option<String>,
    /// What the provider takes in this state.
    pub actions: Vec<GoalAction>,
}

impl SessionGoal {
    pub(super) fn new(session_id: i64, goal: RuntimeGoal) -> Self {
        Self {
            session_id,
            objective: goal.objective,
            status: goal.status,
            tokens_used: goal.tokens_used,
            token_budget: goal.token_budget,
            time_used_seconds: goal.time_used_seconds,
            note: goal.note,
            actions: goal.controls.iter().map(|control| control.action).collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionGoalRequest {
    /// Also stops the turn working on it.
    Pause,
    Resume,
    /// Give the goal up, and stop the turn working on it.
    Stop,
    /// Hide a complete goal.
    Dismiss,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct SessionGoalActionBody {
    pub action: SessionGoalRequest,
}

/// The provider took the change; `app/session_goal_changed` tells when the
/// goal shown changes.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SessionGoalActionAck {
    pub accepted: bool,
}

/// A session's goal changed; clients read it again.
#[derive(Debug, Clone, Serialize)]
pub struct GoalChangedEvent {
    pub session_id: i64,
}
