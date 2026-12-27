//! The long-running goal of a conversation, sent with
//! [`meta::goal_meta`](crate::meta::goal_meta) whenever the native agent says
//! it changed. A connector whose agent has no goals, or says nothing of them,
//! sends none.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalStatus {
    /// The agent goes on by itself until the goal is met.
    Active,
    Paused,
    /// The agent cannot go on without the user's help.
    Blocked,
    /// The account's usage limit stopped it.
    UsageLimited,
    /// It used the whole token budget it was given.
    BudgetLimited,
    Complete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalAction {
    Pause,
    Resume,
    /// Give the goal up.
    Stop,
}

/// An action the agent takes on the goal in its present state. The host sends
/// `prompt` as the conversation's next prompt when the user asks for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GoalControl {
    pub action: GoalAction,
    pub prompt: String,
}

/// Leave out what the agent did not report: a missing figure reads as unknown,
/// `0` as nothing used.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, bon::Builder)]
pub struct Goal {
    /// In the user's words.
    #[builder(start_fn, into)]
    pub objective: String,
    #[builder(start_fn)]
    pub status: GoalStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens_used: Option<u64>,
    /// Only when the goal has a budget.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_budget: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_used_seconds: Option<u64>,
    /// Why it stands where it does, in the agent's words.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[builder(into)]
    pub note: Option<String>,
    /// The host offers these actions and no other.
    #[builder(default)]
    pub controls: Vec<GoalControl>,
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::meta::goal_meta;

    #[test]
    fn a_goal_carries_only_what_the_agent_reported() {
        let goal = Goal::builder("ship it", GoalStatus::UsageLimited)
            .tokens_used(12)
            .controls(vec![GoalControl {
                action: GoalAction::Stop,
                prompt: "/goal clear".into(),
            }])
            .build();
        assert_eq!(
            Value::Object(goal_meta(Some(&goal))),
            json!({ "cadencr": { "goal": {
                "objective": "ship it", "status": "usage_limited", "tokens_used": 12,
                "controls": [{ "action": "stop", "prompt": "/goal clear" }]
            } } })
        );
        assert_eq!(
            Value::Object(goal_meta(None)),
            json!({ "cadencr": { "goal": null } })
        );
    }
}
