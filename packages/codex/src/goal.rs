//! Codex goals (`thread/goal/*`): what the app-server says of one, as a
//! [`RuntimeGoal`], and changes to the goal of a thread no session has open.

use std::sync::Mutex;

use async_trait::async_trait;
use cadencr_agent_api::adapter::{
    AgentRuntimeAdapter, GoalAction, GoalControl, GoalSource, GoalStatus, HistoryContext,
    RuntimeError, RuntimeEvent, RuntimeGoal,
};
use codex_app_server_sdk_rs::{CodexAppServerClient, SdkError};
use serde_json::{json, Value};

use super::event_turn_state::belongs_to_root_thread;
use super::runtime_error::map_sdk_error;
use super::spawn_options::app_server_spawn_options;
use super::timeouts::sdk_control_timeout;
use super::{app_server_failure, CodexAdapter};

pub(super) mod turn_chain;

pub(super) const RESUME_PROMPT: &str = "/goal resume";

/// `None` when the thread has no goal, or one in a state this version does
/// not know: nothing true could be said of it.
pub(super) fn runtime_goal(goal: &Value) -> Option<RuntimeGoal> {
    let objective = goal["objective"].as_str()?;
    let status = match goal["status"].as_str()? {
        "active" => GoalStatus::Active,
        "paused" => GoalStatus::Paused,
        "blocked" => GoalStatus::Blocked,
        "usageLimited" => GoalStatus::UsageLimited,
        "budgetLimited" => GoalStatus::BudgetLimited,
        "complete" => GoalStatus::Complete,
        other => {
            tracing::warn!(status = other, "Codex goal has an unknown status");
            return None;
        }
    };
    Some(
        RuntimeGoal::builder(objective, status)
            .maybe_tokens_used(goal["tokensUsed"].as_u64())
            .maybe_token_budget(goal["tokenBudget"].as_u64().filter(|budget| *budget > 0))
            .maybe_time_used_seconds(goal["timeUsedSeconds"].as_u64())
            .controls(controls(status))
            .build(),
    )
}

/// Resuming is a prompt: it starts a turn, which must carry the
/// conversation's current model and access like any other.
fn controls(status: GoalStatus) -> Vec<GoalControl> {
    let resume = || GoalControl::prompt(GoalAction::Resume, RESUME_PROMPT);
    let stop = GoalControl::native(GoalAction::Stop);
    match status {
        // Nothing works on an active goal after a restart: it resumes too.
        GoalStatus::Active => vec![GoalControl::native(GoalAction::Pause), resume(), stop],
        GoalStatus::Paused | GoalStatus::Blocked | GoalStatus::UsageLimited => {
            vec![resume(), stop]
        }
        // Codex keeps a goal over its budget limited, whatever it is told.
        GoalStatus::BudgetLimited => vec![stop],
        GoalStatus::Complete => Vec::new(),
    }
}

/// Apply `action` to the thread's goal and return the one Codex confirmed.
pub(super) async fn change(
    client: &CodexAppServerClient,
    thread_id: &str,
    action: GoalAction,
) -> Result<Option<RuntimeGoal>, SdkError> {
    let status = match action {
        GoalAction::Stop => {
            sdk_control_timeout(
                "Codex thread/goal/clear",
                client.thread_goal_clear(thread_id),
            )
            .await?;
            return Ok(None);
        }
        GoalAction::Pause => "paused",
        GoalAction::Resume => "active",
    };
    let goal = sdk_control_timeout(
        "Codex thread/goal/set",
        client.thread_goal_set(thread_id, json!({ "status": status })),
    )
    .await?;
    Ok(runtime_goal(&goal))
}

/// [`map_sdk_error`], saying what to do about a Codex without goals.
pub(super) fn goal_error(error: SdkError) -> RuntimeError {
    let unknown = ["thread/goal/set", "thread/goal/get", "thread/goal/clear"]
        .iter()
        .any(|method| error.is_unknown_method(method));
    if unknown {
        return RuntimeError::new("This version of Codex has no goals. Update the Codex CLI.");
    }
    map_sdk_error(error)
}

#[async_trait]
impl GoalSource for CodexAdapter {
    async fn change_resting_goal(
        &self,
        conversation: &HistoryContext,
        action: GoalAction,
    ) -> Result<Option<RuntimeGoal>, RuntimeError> {
        let profile = Some(conversation.profile.as_deref().unwrap_or("default"));
        let resolved = self
            .resolve_profile(profile, &conversation.cwd)
            .await?
            .expect("Codex always resolves a default profile");
        let secrets = app_server_failure::secrets(Some(&resolved.env));
        let client = CodexAppServerClient::spawn_with_options(app_server_spawn_options(
            Some(resolved.env),
            resolved.env_unset,
            Some(conversation.cwd.clone()),
        ))
        .await
        .map_err(map_sdk_error)?;
        let changed = async {
            client.initialize().await?;
            // The thread is not loaded: changing its goal starts no turn.
            change(&client, &conversation.runtime_session_id, action).await
        }
        .await;
        client.shutdown().await;
        changed.map_err(|error| app_server_failure::explain(&client, goal_error(error), &secrets))
    }
}

/// The root thread's goal, as the session needs to know it.
#[derive(Default)]
pub(super) struct GoalTracker(Mutex<Tracked>);

#[derive(Default)]
struct Tracked {
    active: bool,
    start: Start,
}

/// A goal being set or resumed. Codex holds it paused until its first turn
/// runs, which is not a pause anyone asked for.
#[derive(Default, PartialEq, Eq)]
pub(super) enum Start {
    #[default]
    None,
    /// What Codex says is still of the goal before, or of none.
    Preparing,
    /// Asked to be active: it is, once Codex says so.
    Activating,
}

impl GoalTracker {
    pub(super) fn is_active(&self) -> bool {
        self.0.lock().expect("goal tracker lock").active
    }

    /// Codex works on the goal, or is about to.
    pub(super) fn may_run(&self) -> bool {
        let tracked = self.0.lock().expect("goal tracker lock");
        tracked.active || tracked.start != Start::None
    }

    pub(super) fn set_start(&self, start: Start) {
        self.0.lock().expect("goal tracker lock").start = start;
    }

    pub(super) fn record(&self, goal: Option<&RuntimeGoal>) {
        let mut tracked = self.0.lock().expect("goal tracker lock");
        tracked.active = goal.is_some_and(|goal| goal.status == GoalStatus::Active);
    }

    /// The event for a goal notification of `root`. A sub-agent's thread can
    /// have a goal too, which is not the conversation's.
    pub(super) fn observe(&self, method: &str, params: &Value, root: &str) -> Option<RuntimeEvent> {
        if !belongs_to_root_thread(params, root) {
            return None;
        }
        let goal = match method {
            "thread/goal/updated" => runtime_goal(&params["goal"]),
            "thread/goal/cleared" => None,
            _ => return None,
        };
        self.record(goal.as_ref());
        let status = goal.as_ref().map(|goal| goal.status);
        let mut tracked = self.0.lock().expect("goal tracker lock");
        match tracked.start {
            Start::None => {}
            Start::Preparing => return None,
            Start::Activating if matches!(status, None | Some(GoalStatus::Paused)) => return None,
            Start::Activating => tracked.start = Start::None,
        }
        drop(tracked);
        Some(RuntimeEvent::goal_updated_event(
            Some(root.to_string()),
            goal,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codex_goal(status: &str, budget: Value) -> Value {
        json!({
            "threadId": "root", "objective": "ship it", "status": status, "tokenBudget": budget,
            "tokensUsed": 1200, "timeUsedSeconds": 42, "createdAt": 1, "updatedAt": 2
        })
    }

    #[test]
    fn a_goal_without_a_budget_claims_none() {
        let goal = runtime_goal(&codex_goal("active", Value::Null)).unwrap();
        assert_eq!((goal.tokens_used, goal.token_budget), (Some(1200), None));
        assert_eq!(goal.time_used_seconds, Some(42));
        let goal = runtime_goal(&codex_goal("budgetLimited", json!(1000))).unwrap();
        assert_eq!(goal.token_budget, Some(1000));
        assert_eq!(goal.controls, [GoalControl::native(GoalAction::Stop)]);
    }

    #[test]
    fn an_unknown_state_is_not_shown_as_another_one() {
        assert_eq!(runtime_goal(&codex_goal("dreaming", Value::Null)), None);
        assert_eq!(runtime_goal(&Value::Null), None);
    }

    #[test]
    fn only_the_root_threads_goal_is_the_conversations() {
        let tracker = GoalTracker::default();
        let updated = |thread: &str, status: &str| json!({ "threadId": thread, "turnId": "t", "goal": codex_goal(status, Value::Null) });
        let child = updated("child", "active");
        assert!(tracker
            .observe("thread/goal/updated", &child, "root")
            .is_none());
        assert!(!tracker.is_active());

        let root = updated("root", "active");
        let event = tracker
            .observe("thread/goal/updated", &root, "root")
            .unwrap();
        assert!(event.goal_update().unwrap().is_some());
        assert!(tracker.is_active());

        let cleared = json!({ "threadId": "root" });
        let event = tracker
            .observe("thread/goal/cleared", &cleared, "root")
            .unwrap();
        assert_eq!(event.goal_update(), Some(None));
        assert!(!tracker.is_active());
    }

    #[test]
    fn a_goal_being_set_is_not_reported_as_paused() {
        let tracker = GoalTracker::default();
        let seen = |status: &str| {
            let params = json!({ "threadId": "root", "goal": codex_goal(status, Value::Null) });
            tracker
                .observe("thread/goal/updated", &params, "root")
                .is_some()
        };
        tracker.set_start(Start::Preparing);
        assert!(!seen("active"), "the goal before was still counting");
        tracker.set_start(Start::Activating);
        assert!(!seen("paused"));
        assert!(seen("active"));
        assert!(seen("paused"), "this pause is the user's");
    }
}
