//! The session's side of Codex goals. The app-server takes `/goal …` in a
//! prompt as plain words, so the command is recognized here, as Codex's own
//! terminal does, and turned into `thread/goal/*` calls.

use std::sync::atomic::Ordering;

use cadencr_agent_api::adapter::{GoalAction, GoalStatus, RuntimeError, RuntimeEvent, RuntimeGoal};
use cadencr_agent_api::discard::IgnoreClosed;
use serde_json::{json, Value};

use super::super::events::provider_error_event;
use super::super::goal::{self, goal_error, Start};
use super::super::timeouts::sdk_control_timeout;
use super::CodexSession;

const CODEX_GOAL_NOT_ACTIVE: &str = "CODEX_GOAL_NOT_ACTIVE";

#[derive(Debug, PartialEq, Eq)]
pub(super) enum GoalCommand {
    Set(String),
    Pause,
    Resume,
    Clear,
}

/// What to do once the prompt reached Codex.
pub(super) enum AfterPrompt {
    Nothing,
    /// Only now: an active goal starts a turn by itself on an idle thread,
    /// and the prompt would miss it. Not if a Stop came since `interrupts`.
    ActivateGoal {
        interrupts: u64,
    },
}

/// The goal command a prompt starts with. A bare `/goal` stays a prompt: the
/// agent can read its own goal and answer.
fn goal_command(input: &[Value]) -> Option<GoalCommand> {
    let argument = input
        .first()?
        .get("text")?
        .as_str()?
        .trim_start()
        .strip_prefix("/goal")?;
    if !argument.starts_with(char::is_whitespace) {
        return None;
    }
    match argument.trim() {
        "" | "edit" => None,
        "pause" => Some(GoalCommand::Pause),
        "resume" => Some(GoalCommand::Resume),
        "clear" => Some(GoalCommand::Clear),
        objective => Some(GoalCommand::Set(objective.to_string())),
    }
}

impl CodexSession {
    /// Perform the goal command `input` starts with, and put in its place the
    /// words the agent gets. They go nowhere if a Stop came since `interrupts`:
    /// the turn they would start is one the user just stopped.
    pub(super) async fn apply_goal_command(
        &self,
        input: &mut [Value],
        interrupts: u64,
    ) -> Result<AfterPrompt, RuntimeError> {
        let Some(command) = goal_command(input) else {
            return Ok(AfterPrompt::Nothing);
        };
        let activate = AfterPrompt::ActivateGoal { interrupts };
        let (words, after) = match command {
            GoalCommand::Set(objective) => {
                self.prepare_goal(&objective).await?;
                (objective, activate)
            }
            GoalCommand::Resume => {
                let goal = self.read_goal().await?;
                let objective = goal["objective"]
                    .as_str()
                    .ok_or_else(|| RuntimeError::new("This conversation has no goal to resume."))?;
                (
                    format!("Resume working towards the goal: {objective}"),
                    activate,
                )
            }
            GoalCommand::Pause => {
                self.change_live_goal(GoalAction::Pause).await?;
                let words =
                    "The goal is paused. Stop working on it and acknowledge in a few words.";
                (words.to_string(), AfterPrompt::Nothing)
            }
            GoalCommand::Clear => {
                self.change_live_goal(GoalAction::Stop).await?;
                let words =
                    "The goal is dropped. Stop working on it and acknowledge in a few words.";
                (words.to_string(), AfterPrompt::Nothing)
            }
        };
        if self.interrupts.load(Ordering::SeqCst) != interrupts {
            self.report_goal_as_it_is().await;
            return Err(RuntimeError::input_withdrawn(
                "Codex was stopped before this message reached it",
            ));
        }
        if let Some(first) = input.first_mut() {
            first["text"] = Value::String(words);
        }
        Ok(after)
    }

    /// A new goal on a paused footing, in place of the old one: Codex would
    /// count what that one used against it. It is set once before the old one
    /// goes, for a goal Codex refuses to leave the conversation its own.
    async fn prepare_goal(&self, objective: &str) -> Result<(), RuntimeError> {
        self.goal.set_start(Start::Preparing);
        let goal = json!({ "objective": objective, "status": "paused" });
        let set = async {
            let thread = self.thread_id();
            self.client.thread_goal_set(thread, goal.clone()).await?;
            self.client.thread_goal_clear(thread).await?;
            self.client.thread_goal_set(thread, goal).await
        };
        match sdk_control_timeout("Codex thread/goal/set", set).await {
            Ok(_) => Ok(()),
            Err(error) => {
                self.report_goal_as_it_is().await;
                Err(goal_error(error))
            }
        }
    }

    /// The prompt is with Codex (or was refused): make the goal it announced
    /// active, or leave it paused and say so. A prompt delivered stays so
    /// whatever becomes of the goal: sent again, it would run twice.
    pub(super) async fn settle_goal(
        &self,
        after: AfterPrompt,
        delivered: Result<(), RuntimeError>,
    ) -> Result<(), RuntimeError> {
        let AfterPrompt::ActivateGoal { interrupts } = after else {
            return delivered;
        };
        let stopped = || self.interrupts.load(Ordering::SeqCst) != interrupts;
        if delivered.is_err() || stopped() {
            self.report_goal_as_it_is().await;
            return delivered;
        }
        // Told to a Stop that comes now, which then pauses the goal itself.
        self.goal.set_start(Start::Activating);
        let activated = self.change_live_goal(GoalAction::Resume).await;
        if let Err(error) = &activated {
            let message = format!("Codex took the message, but not the goal: {error}");
            let event = provider_error_event(self.thread_id(), message, CODEX_GOAL_NOT_ACTIVE);
            self.local_tx.send(Ok(event)).ignore_closed();
        } else if stopped() {
            // It may have reached Codex before the activation, which then
            // started a turn: stop that one too.
            match self.interrupt_session().await {
                Ok(()) | Err(RuntimeError::NothingToInterrupt) => {}
                Err(error) => tracing::warn!(%error, "Codex goal turn not stopped"),
            }
        }
        let works = |goal: &RuntimeGoal| goal.status == GoalStatus::Active;
        if stopped() || !matches!(&activated, Ok(Some(goal)) if works(goal)) {
            self.report_goal_as_it_is().await;
        }
        Ok(())
    }

    pub(super) async fn change_live_goal(
        &self,
        action: GoalAction,
    ) -> Result<Option<RuntimeGoal>, RuntimeError> {
        let thread_id = self
            .thread
            .id()
            .ok_or_else(|| RuntimeError::new("The Codex conversation is not open yet"))?;
        goal::change(&self.client, thread_id, action)
            .await
            .map_err(goal_error)
    }

    /// A Stop also pauses the goal, before sleep too: left active, Codex would
    /// take the work up again by itself. The turn is interrupted even when
    /// this fails.
    pub(super) async fn pause_goal_for_stop(&self) {
        if !self.goal.may_run() {
            return;
        }
        if let Err(error) = self.change_live_goal(GoalAction::Pause).await {
            tracing::warn!(%error, thread_id = %self.thread_id(), "Codex goal not paused by Stop");
        }
    }

    /// Say where the goal of a thread just opened stands: it may have changed
    /// since Cadencr last heard, in another client for instance.
    pub(super) async fn report_goal(&self) {
        match self.read_goal().await {
            Ok(goal) => {
                let goal = goal::runtime_goal(&goal);
                self.goal.record(goal.as_ref());
                let thread_id = Some(self.thread_id().to_string());
                self.local_tx
                    .send(Ok(RuntimeEvent::goal_updated_event(thread_id, goal)))
                    .ignore_closed();
            }
            Err(error) => tracing::debug!(%error, "Codex goal not read"),
        }
    }

    async fn report_goal_as_it_is(&self) {
        self.goal.set_start(Start::None);
        self.report_goal().await;
    }

    async fn read_goal(&self) -> Result<Value, RuntimeError> {
        sdk_control_timeout(
            "Codex thread/goal/get",
            self.client.thread_goal_get(self.thread_id()),
        )
        .await
        .map_err(goal_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(text: &str) -> Option<GoalCommand> {
        goal_command(&[json!({ "type": "text", "text": text })])
    }

    #[test]
    fn reads_the_goal_commands_codex_has() {
        assert_eq!(
            command("/goal fix the build\nand the tests"),
            Some(GoalCommand::Set("fix the build\nand the tests".into()))
        );
        assert_eq!(command("/goal pause"), Some(GoalCommand::Pause));
        assert_eq!(command(" /goal  resume "), Some(GoalCommand::Resume));
        assert_eq!(command("/goal clear"), Some(GoalCommand::Clear));
    }

    #[test]
    fn leaves_other_prompts_alone() {
        for text in ["/goal", "/goal edit", "/goals x", "my /goal x", "goal x"] {
            assert_eq!(command(text), None, "{text}");
        }
        assert_eq!(goal_command(&[]), None);
        assert_eq!(goal_command(&[json!({ "type": "localImage" })]), None);
    }
}
