use cadencr_conversations::session_status::{
    derive_status_from_db, AgentStatus, DbStatusInputs, PendingKind,
};
use std::future::Future;

use rmcp::model::{CallToolResult, ContentBlock};

/// Extract a required i64 parameter from JSON args, returning a clear error if missing.
#[allow(dead_code)]
pub fn require_i64(args: &serde_json::Value, key: &str) -> Result<i64, String> {
    match args.get(key) {
        Some(value) => value.as_i64().ok_or_else(|| {
            format!(
                "Invalid parameter '{key}': expected an integer, got {}",
                value_type(value)
            )
        }),
        None => Err(format!("Missing required parameter: {key}")),
    }
}

/// How many sessions one bulk read takes.
pub const MAX_SESSION_IDS: usize = 20;

/// The `session_ids` of a bulk read, each once, in the order given. A value
/// that is no id is refused rather than dropped: the caller would read its
/// absence as an answer.
pub fn require_session_ids(args: &serde_json::Value) -> Result<Vec<i64>, String> {
    let values = args
        .get("session_ids")
        .ok_or("Missing required parameter: session_ids")?
        .as_array()
        .ok_or("Invalid parameter 'session_ids': expected an array of integers")?;
    let mut ids = Vec::with_capacity(values.len());
    for value in values {
        let id = value.as_i64().ok_or_else(|| {
            format!(
                "Invalid parameter 'session_ids': expected integers, got {}",
                value_type(value)
            )
        })?;
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    match ids.len() {
        0 => Err("Invalid parameter 'session_ids': give at least one session id".into()),
        1..=MAX_SESSION_IDS => Ok(ids),
        count => Err(format!(
            "Invalid parameter 'session_ids': {count} sessions, at most {MAX_SESSION_IDS} per call"
        )),
    }
}

/// The branch recorded for feature `f`, for the SELECT of a session listing:
/// the one its worktree or its "From branch" checkout was created on (which
/// follows CadencR's own renames), else the one it asked to reuse and has not
/// been given yet.
pub const RECORDED_BRANCH_SQL: &str = "(SELECT value FROM feature_settings
     WHERE feature_id = f.id AND TRIM(value) <> ''
       AND key IN ('worktree_branch', 'feature_branch', 'worktree_reuse_branch')
     ORDER BY CASE key WHEN 'worktree_branch' THEN 0 WHEN 'feature_branch' THEN 1 ELSE 2 END
     LIMIT 1)";

pub fn not_in_project(session_id: i64, project_id: i64) -> String {
    format!("Session {session_id} does not belong to current project {project_id}")
}

/// How much of each list or text fits in `budget`: short ones whole, and what
/// they leave shared evenly between the long ones.
pub fn shares(sizes: &[usize], budget: usize) -> Vec<usize> {
    let mut shares = vec![0; sizes.len()];
    let mut shortest_first: Vec<usize> = (0..sizes.len()).collect();
    shortest_first.sort_by_key(|&index| sizes[index]);
    let mut left = budget;
    for (rank, &index) in shortest_first.iter().enumerate() {
        shares[index] = sizes[index].min(left / (sizes.len() - rank));
        left -= shares[index];
    }
    shares
}

/// What the session is doing now, from its persisted status and gates.
pub fn turn_state(status: &str, pending_permission: bool, pending_question: bool) -> &'static str {
    let derived = derive_status_from_db(DbStatusInputs {
        status_col: status,
        pending_permission,
        pending_question,
    });
    match (derived.status, derived.kind) {
        (AgentStatus::Agent, _) => "working",
        (AgentStatus::Question, Some(PendingKind::Permission)) => "awaiting_permission",
        (AgentStatus::Question, Some(PendingKind::Question)) => "awaiting_question",
        _ => "idle",
    }
}

pub fn lifecycle(status: &str) -> &'static str {
    match status {
        "completed" => "completed",
        "error" => "error",
        _ => "open",
    }
}

pub fn required_str<'a>(args: &'a serde_json::Value, key: &str) -> Result<&'a str, String> {
    match args.get(key) {
        Some(serde_json::Value::String(value)) => Ok(value),
        Some(_) => Err(format!("`{key}` must be a string")),
        None => Err(format!("Missing required parameter: {key}")),
    }
}

fn value_type(value: &serde_json::Value) -> &'static str {
    match value {
        serde_json::Value::Null => "null",
        serde_json::Value::Bool(_) => "boolean",
        serde_json::Value::Number(_) => "non-integer number",
        serde_json::Value::String(_) => "string",
        serde_json::Value::Array(_) => "array",
        serde_json::Value::Object(_) => "object",
    }
}

/// Returns the subprocess-pinned feature id after confirming it matches any
/// `feature_id` the tool's arguments supply — blocks confused-deputy
/// cross-feature attacks.
pub fn pinned_feature_id(args: &serde_json::Value, pinned: i64) -> Result<i64, String> {
    if let Some(arg_fid) = args.get("feature_id").and_then(|v| v.as_i64()) {
        if arg_fid != pinned {
            return Err(format!(
                "feature_id mismatch: subprocess is pinned to {pinned}, but tool call \
                 supplied {arg_fid}"
            ));
        }
    }
    Ok(pinned)
}

/// Wraps text in a successful tool result
pub fn text_result(text: &str) -> CallToolResult {
    CallToolResult::success(vec![ContentBlock::text(text)])
}

/// Wraps error message in an error tool result
pub fn error_result(msg: &str) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(msg)])
}

#[allow(dead_code)]
pub async fn dispatch_tool<Fut>(dispatch: Fut) -> CallToolResult
where
    Fut: Future<Output = Result<String, String>>,
{
    match dispatch.await {
        Ok(text) => text_result(&text),
        Err(e) => error_result(&e),
    }
}

#[cfg(test)]
mod tests {
    use super::{pinned_feature_id, require_i64, require_session_ids, shares, MAX_SESSION_IDS};
    use serde_json::json;

    #[test]
    fn long_items_share_what_the_short_ones_leave() {
        assert_eq!(shares(&[50, 2, 50], 22), [10, 2, 10]);
        assert_eq!(shares(&[3, 0, 4], 100), [3, 0, 4]);
        assert!(shares(&[], 10).is_empty());
    }

    #[test]
    fn require_i64_reports_missing_parameter() {
        let err = require_i64(&json!({}), "session_id").unwrap_err();
        assert_eq!(err, "Missing required parameter: session_id");
    }

    #[test]
    fn require_i64_reports_wrong_parameter_type() {
        let err = require_i64(&json!({ "session_id": "abc" }), "session_id").unwrap_err();
        assert_eq!(
            err,
            "Invalid parameter 'session_id': expected an integer, got string"
        );
    }

    #[test]
    fn session_ids_are_read_once_each_and_never_dropped() {
        let read = |ids: serde_json::Value| require_session_ids(&json!({ "session_ids": ids }));
        assert_eq!(read(json!([3, 1, 3])).unwrap(), [3, 1]);
        for (ids, reason) in [
            (json!([]), "at least one"),
            (json!([1, "2"]), "got string"),
            (json!(1), "expected an array"),
            (json!((0..=MAX_SESSION_IDS).collect::<Vec<_>>()), "at most"),
        ] {
            let error = read(ids).unwrap_err();
            assert!(error.contains(reason), "{error}");
        }
        assert!(require_session_ids(&json!({})).is_err());
    }

    #[tokio::test]
    async fn pinned_feature_id_returns_pin_when_args_empty() {
        assert_eq!(pinned_feature_id(&json!({}), 42).unwrap(), 42);
    }

    #[tokio::test]
    async fn pinned_feature_id_allows_matching_arg() {
        assert_eq!(
            pinned_feature_id(&json!({ "feature_id": 7 }), 7).unwrap(),
            7
        );
    }

    #[tokio::test]
    async fn pinned_feature_id_rejects_mismatched_arg() {
        // Defense in depth: a prompt-injected agent that tries to switch
        // features via the tool-call argument gets an explicit error.
        let err = pinned_feature_id(&json!({ "feature_id": 99 }), 7).unwrap_err();
        assert!(err.contains("mismatch"), "got: {err}");
    }
}
