//! How long the Claude CLI waits on an API stream that went silent.
//!
//! The CLI's own watchdog gives a silent stream 300 s before it aborts the
//! request, and only then retries it. A dropped connection (Wi-Fi switch,
//! sleep, a VPN reconnecting) delivers no reset, so the turn looks frozen for
//! five minutes. `CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS` lowers that wait (the CLI
//! clamps it to 10 s – 30 min); the CLI then retries the request itself and
//! reports each attempt as an `api_retry` frame, which Cadencr shows as
//! "Reconnecting…". The API keeps a healthy stream busy with `ping` events, so
//! a minute without a single byte means the connection is gone.

use std::collections::HashMap;

const KEY: &str = "CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS";
const IDLE_TIMEOUT_MS: &str = "60000";

/// The spawn env with the stall timeout added, unless the profile or the
/// service's own environment already sets one: the user's value wins.
pub(super) fn with_stall_timeout(
    env: Option<HashMap<String, String>>,
    inherited: impl Fn(&str) -> bool,
) -> Option<HashMap<String, String>> {
    if env.as_ref().is_some_and(|env| env.contains_key(KEY)) || inherited(KEY) {
        return env;
    }
    let mut env = env.unwrap_or_default();
    env.insert(KEY.to_string(), IDLE_TIMEOUT_MS.to_string());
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
    fn adds_the_timeout_to_an_empty_spawn_env() {
        let env = with_stall_timeout(None, |_| false).unwrap();
        assert_eq!(env.get(KEY).map(String::as_str), Some(IDLE_TIMEOUT_MS));
    }

    #[test]
    fn keeps_the_profile_env_beside_the_timeout() {
        let profile = HashMap::from([("ANTHROPIC_BASE_URL".to_string(), "x".to_string())]);
        let env = with_stall_timeout(Some(profile), |_| false).unwrap();
        assert_eq!(env.get("ANTHROPIC_BASE_URL").map(String::as_str), Some("x"));
        assert_eq!(env.get(KEY).map(String::as_str), Some(IDLE_TIMEOUT_MS));
    }

    #[test]
    fn a_profile_value_wins() {
        let profile = HashMap::from([(KEY.to_string(), "120000".to_string())]);
        let env = with_stall_timeout(Some(profile), |_| false).unwrap();
        assert_eq!(env.get(KEY).map(String::as_str), Some("120000"));
    }

    #[test]
    fn an_inherited_value_wins() {
        assert_eq!(with_stall_timeout(None, |key| key == KEY), None);
    }
}
