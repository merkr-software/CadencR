//! The long-running goal of a conversation: what the agent keeps working
//! towards across turns, where it stands and what it used.
//!
//! The provider owns the goal. An adapter reports each state its CLI confirmed
//! as a [`RuntimeEvent::goal_updated_event`]; the host keeps the last one and
//! never works one out itself. A provider whose CLI says nothing about goals
//! sends no event, and nothing is shown.

use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::json;

mod wire;

use super::branching::HistoryContext;
use super::error::RuntimeError;
use super::event_types::{RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum GoalStatus {
    /// The agent goes on by itself until the goal is met.
    Active,
    Paused,
    /// The agent cannot go on without help.
    Blocked,
    /// The account's usage limit stopped it.
    UsageLimited,
    /// It used the whole token budget it was given.
    BudgetLimited,
    Complete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum GoalAction {
    Pause,
    Resume,
    /// Give the goal up: the provider forgets it.
    Stop,
}

/// An action the provider takes on this goal in its present state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoalControl {
    pub action: GoalAction,
    /// The prompt that performs it, for a provider that only takes it as one
    /// (`/goal clear`). Without it the host calls
    /// [`change_goal`](super::AgentRuntimeSession::change_goal), or
    /// [`GoalSource::change_resting_goal`] when no runtime is live.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
}

impl GoalControl {
    pub fn native(action: GoalAction) -> Self {
        Self {
            action,
            prompt: None,
        }
    }

    pub fn prompt(action: GoalAction, prompt: impl Into<String>) -> Self {
        Self {
            action,
            prompt: Some(prompt.into()),
        }
    }
}

/// A goal as the provider last reported it. A figure it did not give stays
/// `None`, which is not the same as nothing used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, bon::Builder)]
pub struct RuntimeGoal {
    /// In the user's words.
    #[builder(start_fn, into)]
    pub objective: String,
    #[builder(start_fn)]
    pub status: GoalStatus,
    pub tokens_used: Option<u64>,
    /// `None` when the goal has no budget.
    pub token_budget: Option<u64>,
    pub time_used_seconds: Option<u64>,
    /// Why it stands where it does, in the provider's words.
    pub note: Option<String>,
    /// What the provider takes now; the host offers nothing else.
    #[serde(default)]
    #[builder(default)]
    pub controls: Vec<GoalControl>,
}

/// Goals of conversations that have no live runtime.
#[async_trait]
pub trait GoalSource: Send + Sync {
    /// Apply a native `action` to the conversation's goal and return the goal
    /// the provider confirmed, `None` once it has none.
    async fn change_resting_goal(
        &self,
        conversation: &HistoryContext,
        action: GoalAction,
    ) -> Result<Option<RuntimeGoal>, RuntimeError>;
}

impl RuntimeEvent {
    /// The conversation's goal changed; `None` once it has none. Never part of
    /// the transcript.
    pub fn goal_updated_event(session_id: Option<String>, goal: Option<RuntimeGoal>) -> Self {
        Self::new(
            RuntimeEventMetadata {
                session_id,
                raw: json!({ "type": "goal_updated" }),
                ..RuntimeEventMetadata::default()
            },
            RuntimeEventKind::GoalUpdated(goal.map(Arc::new)),
        )
    }

    /// `Some(None)`: the conversation no longer has a goal.
    pub fn goal_update(&self) -> Option<Option<&RuntimeGoal>> {
        match &self.kind {
            RuntimeEventKind::GoalUpdated(goal) => Some(goal.as_deref()),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_goal_event_stays_out_of_the_transcript_and_tells_a_cleared_goal() {
        let goal = RuntimeGoal::builder("ship it", GoalStatus::Active).build();
        let set = RuntimeEvent::goal_updated_event(Some("s".into()), Some(goal.clone()));
        assert_eq!(set.goal_update(), Some(Some(&goal)));
        assert!(set.is_operational_only());

        let cleared = RuntimeEvent::goal_updated_event(None, None);
        assert_eq!(cleared.goal_update(), Some(None));
    }

    #[test]
    fn a_stored_goal_reads_back_with_unknown_figures_still_unknown() {
        let goal = RuntimeGoal::builder("ship it", GoalStatus::UsageLimited)
            .controls(vec![
                GoalControl::native(GoalAction::Stop),
                GoalControl::prompt(GoalAction::Resume, "/goal resume"),
            ])
            .build();
        let text = serde_json::to_string(&goal).unwrap();
        assert!(text.contains(r#""status":"usage_limited""#), "{text}");
        let read: RuntimeGoal = serde_json::from_str(&text).unwrap();
        assert_eq!(read, goal);
        assert_eq!(read.tokens_used, None);
    }
}
