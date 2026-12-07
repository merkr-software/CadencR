//! SDK hook callbacks: hooks the host declares in `initialize`, which the CLI
//! then calls back over the control protocol (`hook_callback`) and waits on.
//!
//! Only `PreToolUse` is wired: it lets a host hold a tool until some work of
//! its own is done, without delaying the prompt that leads to the tool.

use std::sync::Arc;

use async_trait::async_trait;
use serde_json::Value;
use tokio::io::BufWriter;
use tokio::process::ChildStdin;
use tokio::sync::Mutex;
use tracing::{debug, warn};

use super::wire::{build_success_ack, write_to_stdin};

/// The callback id Claude Code echoes in `hook_callback` for [`PreToolUse`].
const PRE_TOOL_USE_CALLBACK: &str = "pre_tool_use";

/// Runs before each tool the CLI is about to execute (Claude Code's
/// `PreToolUse` event, subagents and background work included). The tool
/// waits for the future to finish; the usual permission flow then decides
/// exactly as without the hook.
#[async_trait]
pub trait PreToolUse: Send + Sync {
    async fn before_tool(&self);
}

/// The `hooks` field of the `initialize` request, when the host has any.
pub(super) fn initialize_hooks(pre_tool_use: bool) -> Option<Value> {
    pre_tool_use.then(|| {
        serde_json::json!({
            "PreToolUse": [{ "hookCallbackIds": [PRE_TOOL_USE_CALLBACK] }]
        })
    })
}

/// Answer one `hook_callback` request on its own task, so the reader keeps
/// routing other messages while the host holds the tool.
pub(super) fn answer_hook_callback(
    raw: &Value,
    process_stdin: Arc<Mutex<Option<BufWriter<ChildStdin>>>>,
    pre_tool_use: Option<Arc<dyn PreToolUse>>,
) {
    let request_id = raw
        .get("request_id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let callback_id = raw
        .pointer("/request/callback_id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    tokio::spawn(async move {
        match (callback_id.as_str(), pre_tool_use) {
            (PRE_TOOL_USE_CALLBACK, Some(hook)) => hook.before_tool().await,
            // An empty output lets the CLI go on as if no hook were declared.
            (other, _) => debug!(callback_id = other, "no host hook for this callback"),
        }
        if let Err(error) = write_to_stdin(&process_stdin, &build_success_ack(&request_id)).await {
            warn!(%error, "could not answer a hook callback; the CLI may wait on it");
        }
    });
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use async_trait::async_trait;
    use futures::StreamExt;
    use tempfile::TempDir;

    use super::{initialize_hooks, PreToolUse};
    use crate::options::Options;
    use crate::query::query;
    use crate::query::test_support::write_mock_cli;

    #[test]
    fn hooks_are_declared_only_when_the_host_has_one() {
        assert_eq!(initialize_hooks(false), None);
        let hooks = initialize_hooks(true).expect("hooks");
        assert_eq!(hooks["PreToolUse"][0]["hookCallbackIds"][0], "pre_tool_use");
    }

    struct SlowGate(Arc<AtomicUsize>);

    #[async_trait]
    impl PreToolUse for SlowGate {
        async fn before_tool(&self) {
            tokio::time::sleep(Duration::from_millis(50)).await;
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    /// The CLI's tool waits for the host's hook: the answer only comes once
    /// `before_tool` has finished, and the `initialize` request declares it.
    #[tokio::test]
    async fn a_pre_tool_use_callback_is_answered_after_the_host_hook_ran() {
        let dir = TempDir::new().unwrap();
        let script = r#"#!/bin/sh
read -r INIT_REQ
case "$INIT_REQ" in *'"hookCallbackIds":["pre_tool_use"]'*) ;; *) echo "no hooks: $INIT_REQ" >&2; exit 3;; esac
read -r USER_PROMPT
echo '{"type":"system","subtype":"init","uuid":"u1","session_id":"s","claude_code_version":"1.0","cwd":"/tmp","tools":[],"mcp_servers":[],"model":"m","permission_mode":"default","slash_commands":[],"output_style":"stream","skills":[],"plugins":[]}'
echo '{"type":"control_request","request_id":"hook_1","request":{"subtype":"hook_callback","callback_id":"pre_tool_use","input":{"tool_name":"Bash"},"tool_use_id":"toolu_1"}}'
read -r HOOK_ANSWER
case "$HOOK_ANSWER" in *'"request_id":"hook_1"'*) ;; *) exit 4;; esac
echo '{"type":"result","subtype":"success","uuid":"u2","session_id":"s","duration_ms":1,"duration_api_ms":1,"is_error":false,"num_turns":1,"result":"ok","errors":null,"stop_reason":"end_turn","total_cost_usd":0.0,"usage":{"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":0},"permission_denials":[],"structured_output":null}'
"#;
        let ran = Arc::new(AtomicUsize::new(0));
        let options = Options {
            path_to_cli: Some(write_mock_cli(dir.path(), script)),
            pre_tool_use: Some(Arc::new(SlowGate(Arc::clone(&ran)))),
            ..Options::default()
        };
        let mut q = query(serde_json::Value::String("hi".into()), options)
            .await
            .unwrap();
        let mut results = 0;
        while let Some(message) = q.next().await {
            if matches!(message.unwrap(), crate::messages::SdkMessage::Result { .. }) {
                results += 1;
            }
        }
        assert_eq!(results, 1);
        assert_eq!(ran.load(Ordering::SeqCst), 1);
    }
}
