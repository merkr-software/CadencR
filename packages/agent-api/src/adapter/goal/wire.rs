//! The goal object external connectors send, checked before it is shown.

use std::collections::HashSet;

use serde_json::Value;

use super::RuntimeGoal;

const MAX_OBJECTIVE_CHARS: usize = 8_000;
const MAX_NOTE_CHARS: usize = 2_000;
const MAX_PROMPT_CHARS: usize = 200;

impl RuntimeGoal {
    /// Read a connector's goal object (`docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md`),
    /// `None` for `null`, or say which rule it breaks.
    pub fn from_wire(value: &Value) -> Result<Option<Self>, String> {
        if value.is_null() {
            return Ok(None);
        }
        let goal: Self =
            serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
        check_text("objective", &goal.objective, MAX_OBJECTIVE_CHARS)?;
        if let Some(note) = &goal.note {
            check_text("note", note, MAX_NOTE_CHARS)?;
        }
        if goal.token_budget == Some(0) {
            return Err("token_budget must be left out when there is none".into());
        }
        let mut actions = HashSet::new();
        for control in &goal.controls {
            if !actions.insert(control.action as u8) {
                return Err(format!("{:?} is offered twice", control.action));
            }
            // A connector has no other way to be told.
            let prompt = control
                .prompt
                .as_deref()
                .ok_or_else(|| format!("{:?} needs the prompt that performs it", control.action))?;
            check_text("control prompt", prompt, MAX_PROMPT_CHARS)?;
        }
        Ok(Some(goal))
    }
}

fn check_text(what: &str, text: &str, max: usize) -> Result<(), String> {
    let printable = |c: char| !c.is_control() || matches!(c, '\n' | '\t');
    if text.trim().is_empty() || text.chars().count() > max || !text.chars().all(printable) {
        return Err(format!("{what} must be 1-{max} printable characters"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::adapter::GoalStatus;

    #[test]
    fn reads_a_goal_and_its_absence() {
        assert_eq!(RuntimeGoal::from_wire(&Value::Null), Ok(None));
        let goal = RuntimeGoal::from_wire(&json!({
            "objective": "Fix the build", "status": "active", "tokens_used": 1200,
            "controls": [{ "action": "stop", "prompt": "/goal clear" }], "later": true
        }))
        .unwrap()
        .unwrap();
        assert_eq!(goal.status, GoalStatus::Active);
        assert_eq!((goal.tokens_used, goal.token_budget), (Some(1200), None));
    }

    #[test]
    fn refuses_what_could_not_be_shown_or_performed() {
        for broken in [
            json!({ "objective": " ", "status": "active" }),
            json!({ "objective": "x", "status": "sleeping" }),
            json!({ "objective": "x", "status": "active", "token_budget": 0 }),
            json!({ "objective": "x", "status": "active", "controls": [{ "action": "stop" }] }),
            json!({ "objective": "x", "status": "active", "controls": [
                { "action": "stop", "prompt": "a" }, { "action": "stop", "prompt": "b" }] }),
        ] {
            assert!(RuntimeGoal::from_wire(&broken).is_err(), "{broken}");
        }
    }
}
