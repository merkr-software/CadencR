use serde_json::{json, Value};

pub(super) const DESCRIPTION: &str = "Merge a session's committed branch into its base branch (--no-ff, like the Merge dialog) in the checkout of that base, which must be clean. Returns merged, merged_commit, source_branch, target_branch and checkout: where the base is checked out, at merged_commit (null if checked out nowhere). A conflict merges nothing and lists conflict_files with how to resolve it.";

pub(super) fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": { "type": "number", "description": "Session whose branch is merged." }
        },
        "required": ["session_id"]
    })
}
