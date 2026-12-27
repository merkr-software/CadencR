//! Environment variables Cadencr sets on every CLI spawn as defaults: a value
//! from the profile or from the service's own environment always wins.

use std::collections::HashMap;

/// Claude Code's todo tools (`TaskCreate`, `TaskUpdate`, `TaskList`,
/// `TaskGet`), the source of the composer's todo list and the sidebar's count.
///
/// Since CLI 2.1.233 they are off for recent models unless this is set. The
/// CLI defers them behind `ToolSearch`, so a request only carries their names.
const TODO_TOOLS: &str = "CLAUDE_CODE_ENABLE_TODO_TOOLS";

/// The spawn env with the todo tools on, unless the user already decided.
pub(super) fn with_todo_tools(
    env: Option<HashMap<String, String>>,
    inherited: impl Fn(&str) -> bool,
) -> Option<HashMap<String, String>> {
    with_default(env, TODO_TOOLS, "1", inherited)
}

/// `env` with `key` set to `value`, unless the profile or the environment the
/// CLI inherits already decides it.
pub(super) fn with_default(
    env: Option<HashMap<String, String>>,
    key: &str,
    value: &str,
    inherited: impl Fn(&str) -> bool,
) -> Option<HashMap<String, String>> {
    if env.as_ref().is_some_and(|env| env.contains_key(key)) || inherited(key) {
        return env;
    }
    let mut env = env.unwrap_or_default();
    env.insert(key.to_string(), value.to_string());
    Some(env)
}

/// Whether the service's own environment sets `key` (inherited by the CLI).
pub(super) fn inherited(key: &str) -> bool {
    std::env::var_os(key).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn todo_tools_are_on_by_default() {
        let profile = HashMap::from([("ANTHROPIC_BASE_URL".to_string(), "x".to_string())]);
        for env in [None, Some(profile)] {
            let env = with_todo_tools(env, |_| false).unwrap();
            assert_eq!(env.get(TODO_TOOLS).map(String::as_str), Some("1"));
        }
    }

    #[test]
    fn the_users_choice_wins() {
        let profile = HashMap::from([(TODO_TOOLS.to_string(), "0".to_string())]);
        let env = with_todo_tools(Some(profile), |_| false).unwrap();
        assert_eq!(env.get(TODO_TOOLS).map(String::as_str), Some("0"));
        assert_eq!(with_todo_tools(None, |key| key == TODO_TOOLS), None);
    }
}
