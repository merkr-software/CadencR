use serde_json::{json, Value};
use std::path::Path;

use crate::client::CodexAppServerClient;
use crate::error::SdkError;
use crate::parse::{parse_thread_handle, parse_thread_snapshot};
use crate::types::{ThreadHandle, ThreadSnapshot};

impl CodexAppServerClient {
    pub async fn thread_start(&self, params: Value) -> Result<ThreadHandle, SdkError> {
        let result = self.request("thread/start", params).await?;
        parse_thread_handle(&result)
    }

    pub async fn thread_resume(&self, params: Value) -> Result<ThreadHandle, SdkError> {
        let result = self.request("thread/resume", params).await?;
        parse_thread_handle(&result)
    }

    pub async fn thread_fork(
        &self,
        thread_id: &str,
        cwd: &Path,
    ) -> Result<ThreadSnapshot, SdkError> {
        let params = json!({
            "threadId": thread_id,
            "cwd": cwd.to_string_lossy(),
        });
        let result = self.request("thread/fork", params).await?;
        parse_thread_snapshot(&result)
    }

    pub async fn thread_rollback(&self, thread_id: &str, num_turns: u32) -> Result<(), SdkError> {
        self.request(
            "thread/rollback",
            json!({
                "threadId": thread_id,
                "numTurns": num_turns,
            }),
        )
        .await
        .map(|_| ())
    }

    /// Replace the thread's history with the turns before `before_turn_id`
    /// (that turn and every later one are dropped). History only: files are
    /// left as they are.
    pub async fn thread_revert(
        &self,
        thread_id: &str,
        before_turn_id: &str,
    ) -> Result<(), SdkError> {
        self.request(
            "thread/revert",
            json!({
                "threadId": thread_id,
                "beforeTurnId": before_turn_id,
            }),
        )
        .await
        .map(|_| ())
    }

    /// Stop a command the thread still runs (Codex keeps a command running
    /// past its turn, as a background terminal), with every process it
    /// started. `process_id` is the command item's `processId`. Returns
    /// whether a running command was stopped.
    pub async fn thread_background_terminal_terminate(
        &self,
        thread_id: &str,
        process_id: &str,
    ) -> Result<bool, SdkError> {
        let result = self
            .request(
                "thread/backgroundTerminals/terminate",
                json!({
                    "threadId": thread_id,
                    "processId": process_id,
                }),
            )
            .await?;
        Ok(result
            .get("terminated")
            .and_then(Value::as_bool)
            .unwrap_or(false))
    }

    /// The commands the thread still runs past their turn (its background
    /// terminals), as their command items' ids.
    pub async fn thread_background_terminal_items(
        &self,
        thread_id: &str,
    ) -> Result<Vec<String>, SdkError> {
        let mut items = Vec::new();
        let mut cursor = Value::Null;
        loop {
            let result = self
                .request(
                    "thread/backgroundTerminals/list",
                    json!({ "threadId": thread_id, "cursor": cursor }),
                )
                .await?;
            let page = result
                .get("data")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    SdkError::Protocol("thread/backgroundTerminals/list without data".to_string())
                })?;
            items.extend(
                page.iter()
                    .filter_map(|terminal| terminal.get("itemId").and_then(Value::as_str))
                    .map(ToOwned::to_owned),
            );
            cursor = result.get("nextCursor").cloned().unwrap_or(Value::Null);
            if cursor.is_null() {
                return Ok(items);
            }
        }
    }

    pub async fn thread_read(
        &self,
        thread_id: &str,
        include_turns: bool,
    ) -> Result<ThreadSnapshot, SdkError> {
        let result = self
            .request(
                "thread/read",
                json!({
                    "threadId": thread_id,
                    "includeTurns": include_turns,
                }),
            )
            .await?;
        parse_thread_snapshot(&result)
    }

    /// Archive a thread: it leaves the thread list but is not deleted.
    pub async fn thread_archive(&self, thread_id: &str) -> Result<(), SdkError> {
        self.request("thread/archive", json!({ "threadId": thread_id }))
            .await
            .map(|_| ())
    }

    pub async fn thread_unsubscribe(&self, thread_id: &str) -> Result<(), SdkError> {
        self.request("thread/unsubscribe", json!({ "threadId": thread_id }))
            .await
            .map(|_| ())
    }

    /// The thread's goal, `null` when it has none. Works on a thread that is
    /// not loaded, like the two calls below.
    pub async fn thread_goal_get(&self, thread_id: &str) -> Result<Value, SdkError> {
        self.request("thread/goal/get", json!({ "threadId": thread_id }))
            .await
            .map(goal_of)
    }

    /// Change the fields `changes` holds (`objective`, `status`,
    /// `tokenBudget`) and return the goal. Setting the status `active` on an
    /// idle loaded thread starts a turn.
    pub async fn thread_goal_set(
        &self,
        thread_id: &str,
        changes: Value,
    ) -> Result<Value, SdkError> {
        let mut params = json!({ "threadId": thread_id, "origin": "user" });
        if let (Some(params), Value::Object(changes)) = (params.as_object_mut(), changes) {
            params.extend(changes);
        }
        self.request("thread/goal/set", params).await.map(goal_of)
    }

    /// Forget the thread's goal; a thread without one is left as it is.
    pub async fn thread_goal_clear(&self, thread_id: &str) -> Result<(), SdkError> {
        self.request(
            "thread/goal/clear",
            json!({ "threadId": thread_id, "origin": "user" }),
        )
        .await
        .map(|_| ())
    }

    pub async fn thread_compact_start(&self, thread_id: &str) -> Result<(), SdkError> {
        self.request("thread/compact/start", json!({ "threadId": thread_id }))
            .await
            .map(|_| ())
    }

    /// Run a user-authored shell command through Codex's native user-shell
    /// route. Codex owns execution, transcript events, and context insertion.
    pub async fn thread_shell_command(
        &self,
        thread_id: &str,
        command: &str,
    ) -> Result<(), SdkError> {
        self.request(
            "thread/shellCommand",
            thread_shell_command_params(thread_id, command),
        )
        .await
        .map(|_| ())
    }
}

fn goal_of(mut response: Value) -> Value {
    response["goal"].take()
}

fn thread_shell_command_params(thread_id: &str, command: &str) -> Value {
    json!({
        "threadId": thread_id,
        "command": command,
    })
}

#[cfg(test)]
mod tests {
    use super::thread_shell_command_params;
    use serde_json::json;

    #[test]
    fn shell_command_uses_v2_schema_fields() {
        assert_eq!(
            thread_shell_command_params("thread-1", "printf hello | cat"),
            json!({
                "threadId": "thread-1",
                "command": "printf hello | cat",
            })
        );
    }
}
