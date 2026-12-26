//! Descriptions and inputs of the project tools that read, spawn, message and
//! answer sessions. `project_schema` lists every project tool, in order.

use serde_json::{json, Value};

use super::project_node_schema::on_any_machine;
use crate::domain::agents::providers::provider_registry;

/// What the spawn schema says about one provider.
struct Provider {
    provider_id: &'static str,
    model_guidance: Option<&'static str>,
}

pub(super) fn schema(name: &str) -> (&'static str, Value) {
    match name {
        "project_list_sessions" => (
            "List recent sessions in this project. Check it before spawning to avoid duplicate work.",
            list_sessions_schema(),
        ),
        "project_read_session" => (
            "Read a session of this project, paginated and filtered. With node + session_uuid instead of session_id: a session on another machine of the mesh.",
            read_session_schema(),
        ),
        "project_read_session_tail" => (
            "Recovery/debug read after a cursor. Followed gates and awaited replies arrive automatically: never poll a child's tail.",
            read_session_tail_schema(),
        ),
        "project_get_session_status" => (
            "Recovery snapshot of one session's status (or another machine's, with node). Followed events arrive automatically: never poll status to wait for a child.",
            on_any_machine(required_session_schema(), "session_id", "session_uuid"),
        ),
        "project_read_session_outcomes" => (
            "How several sessions of this project ended, in one call: status, turn state, last assistant text, later error.",
            super::outcomes_schema::schema(),
        ),
        "project_get_worktree_status" => (
            "Worktree path and branch of this project's sessions. With session ids, also the files each one changed (edit tools, uncommitted, committed but unmerged).",
            get_worktree_status_schema(),
        ),
        "project_find_related_sessions" => (
            "Search this project's session history for related work before spawning or editing.",
            find_related_sessions_schema(),
        ),
        "project_compare_sessions" => (
            "Compare two sessions of this project and their worktree status.",
            compare_sessions_schema(),
        ),
        "project_link_sessions" => (
            "Record an explicit relationship between two sessions of this project.",
            link_sessions_schema(),
        ),
        "project_list_agent_providers" => (
            "List canonical provider ids, models, and each model's thinking levels for project_spawn_session. A long catalog lists only its default model unless provider or query asks for more.",
            list_agent_providers_schema(),
        ),
        "project_spawn_session" => (
            "Create a CadencR session, in your own project unless project_id or project_path selects another (see workspace_list_projects). With follow, the child's <cadencr-gate> and <cadencr-reply> events steer your current turn: do not poll status, tails, or pending gates.",
            project_spawn_session_schema(),
        ),
        "project_send_session_message" => (
            "Send a provenance-tracked message to another session of this project (or another machine's, with node). It steers the active target turn by default.",
            on_any_machine(
                super::send_message_schema::schema(
                    "Current-project session id receiving the follow-up message.",
                ),
                "target_session_id",
                "target_session_uuid",
            ),
        ),
        "project_list_pending_gates" => (
            "Recovery only, after a missed or stale notification: list a linked child's pending gates. A live <cadencr-gate> already holds the request id, kind, options, and payload; never poll this tool.",
            on_any_machine(required_session_schema(), "session_id", "session_uuid"),
        ),
        "project_respond_gate" => (
            "Answer a linked child's gate with the session id, request id, kind, and payload of its automatically delivered <cadencr-gate>. A gate with from-node: answer with node + session_uuid.",
            on_any_machine(respond_gate_schema(), "session_id", "session_uuid"),
        ),
        "project_archive_session" => (
            super::project_archive_schema::DESCRIPTION,
            super::project_archive_schema::schema("Session id in this project, not your own."),
        ),
        "project_merge_session" => (
            super::project_merge_schema::DESCRIPTION,
            super::project_merge_schema::schema(),
        ),
        "project_get_ui_catalog" | "project_ask_ui" => (
            super::project_ui_schema::description(name),
            super::project_ui_schema::schema(name),
        ),
        _ => unreachable!("unknown project tool {name}"),
    }
}

fn session_id_property() -> Value {
    json!({ "type": "number", "description": "Session id in this project." })
}

fn limit_property() -> Value {
    json!({ "type": "number", "description": "Maximum rows/messages (clamped)." })
}

fn include_tool_details_property() -> Value {
    json!({ "type": "boolean", "description": "Include full tool payloads (can be large)." })
}

fn include_metadata_property() -> Value {
    json!({ "type": "boolean", "description": "Include provenance metadata." })
}

fn after_message_id_property() -> Value {
    json!({ "type": "number", "description": "Messages after this id. Recovery/debug only for followed children; do not poll." })
}

fn list_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "limit": limit_property(),
            "cursor": {
                "type": "object",
                "properties": {
                    "before_session_id": { "type": "number" },
                    "before_started_at": { "type": "string" }
                },
                "description": "The previous page's next_cursor, unchanged."
            }
        }
    })
}

fn read_session_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "roles": { "type": "array", "items": { "type": "string" }, "description": "Message roles to keep, e.g. user, assistant, tool." },
            "message_types": { "type": "array", "items": { "type": "string" }, "description": "message_type values to keep, e.g. text, tool_call, tool_result." },
            "after_message_id": after_message_id_property(),
            "before_message_id": { "type": "number", "description": "Messages before this id." },
            "limit": limit_property(),
            "include_tool_details": include_tool_details_property(),
            "include_metadata": include_metadata_property(),
            "query": { "type": "string", "description": "Full-text search query." },
            "node": { "type": "string", "description": "Another machine's id; then give session_uuid." },
            "session_uuid": { "type": "string", "description": "Its cross-machine uuid, with node." }
        }
    })
}

fn read_session_tail_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "after_message_id": after_message_id_property(),
            "limit": limit_property(),
            "include_tool_details": include_tool_details_property(),
            "include_metadata": include_metadata_property()
        },
        "required": ["session_id"]
    })
}

fn required_session_schema() -> Value {
    json!({
        "type": "object",
        "properties": { "session_id": session_id_property() },
        "required": ["session_id"]
    })
}

fn get_worktree_status_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "session_ids": super::outcomes_schema::session_ids_property()
        }
    })
}

fn find_related_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "Full-text search query." },
            "limit": limit_property(),
            "snippet_chars": { "type": "number", "description": "Maximum characters per result snippet." }
        },
        "required": ["query"]
    })
}

fn compare_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "left_session_id": session_id_property(),
            "right_session_id": session_id_property()
        },
        "required": ["left_session_id", "right_session_id"]
    })
}

fn link_sessions_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target_session_id": session_id_property(),
            "node": { "type": "string", "description": "Another machine's id; then give target_session_uuid." },
            "target_session_uuid": { "type": "string", "description": "Target's cross-machine uuid, with node. Handoff links only: a spawn links itself." },
            "link_type": {
                "type": "string",
                "enum": ["spawned", "messaged", "referenced", "handoff"],
                "description": "Relationship to record."
            },
            "note": { "type": "string", "description": "Short provenance note: why this link or session exists." }
        }
    })
}

fn list_agent_providers_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "provider": { "type": "string", "description": "Provider id or alias: list only it, with its whole model catalog." },
            "query": { "type": "string", "description": "Case-insensitive text: list only models whose id or label contains it (long results are cut; add provider for all)." }
        }
    })
}

fn respond_gate_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "session_id": session_id_property(),
            "request_id": { "type": "string", "description": "Request id from the <cadencr-gate>." },
            "decision": {
                "oneOf": [
                    {"type":"object","properties":{"type":{"const":"permission"},"action":{"type":"string","enum":["allow_once","allow_always","deny"]},"message":{"type":"string"}},"required":["type","action"]},
                    {"type":"object","properties":{"type":{"const":"plan"},"action":{"type":"string","enum":["approve","request_changes","reject"]},"message":{"type":"string"}},"required":["type","action"]},
                    {"type":"object","properties":{"type":{"const":"question"},"answers":{"oneOf":[{"type":"object"},{"type":"array"},{"type":"string"}]}},"required":["type","answers"]}
                ],
                "description": "Answer matching the gate kind: permission, plan, or question."
            }
        },
        "required": ["session_id", "request_id", "decision"]
    })
}

/// Read from the live registry on each call: it includes the providers
/// installed at startup.
pub fn project_spawn_session_schema() -> Value {
    let providers: Vec<_> = provider_registry()
        .iter()
        .map(|provider| Provider {
            provider_id: provider.id(),
            model_guidance: provider.metadata().model_guidance(),
        })
        .collect();
    spawn_session_schema(&providers)
}

fn spawn_session_schema(providers: &[Provider]) -> Value {
    let ids: Vec<_> = providers
        .iter()
        .map(|provider| provider.provider_id)
        .collect();
    json!({
        "type": "object",
        "properties": {
            "title": { "type": "string", "description": "Session title." },
            "initial_message": { "type": "string", "description": "First user message. Pass it as structured argument data instead of interpolating this message into source code." },
            "project_id": { "type": "number", "description": "Target project id from workspace_list_projects; omit for your own project." },
            "project_path": { "type": "string", "description": "Alternative to project_id: a registered project root path exactly as workspace_list_projects shows it. If both are given they must agree." },
            "node": { "type": "string", "description": "Another machine's id to run on (omit: this one). It sees only what origin has: push first. Refuses follow.merge/stop, read_only, profile, permission_mode \"inherit\"." },
            "provider": { "type": "string", "enum": ids, "description": "Canonical provider id; common aliases are normalized." },
            "model": { "type": "string", "description": model_description(providers) },
            "thinking_level": { "type": "string", "description": "One of the target provider/model pair's thinking_levels from project_list_agent_providers. Omitted: the last selection for that provider/model, else its default_thinking_level (a configuration profile keeps its own level)." },
            "permission_mode": { "type": "string", "description": "Omit for the provider default; \"inherit\" copies your own mode (same provider only)." },
            "codex_permission_mode": { "type": "string", "description": "Legacy access mode: default, autoReview, or fullAccess." },
            "read_only": { "type": "boolean", "description": "Replaces permission_mode; response readOnly says how." },
            "source_note": { "type": "string", "description": "Short provenance note: why this link or session exists." },
            "branch": {
                "type": "object",
                "properties": {
                    "mode": { "type": "string", "enum": ["none", "new_project_branch", "new_worktree", "reuse_worktree", "pushed_branch"], "description": "Prefer new_worktree for independent implementation tasks. With node: pushed_branch, new_worktree or none." },
                    "base": { "type": "string", "description": "Base branch for new_worktree/new_project_branch, usually main." },
                    "reuse_branch": { "type": "string", "description": "Existing branch for reuse_worktree, or the pushed branch for pushed_branch." }
                },
                "description": "Worktree/branch of the new session."
            },
            "follow": {
                "type": "object",
                "properties": {
                    "gates": { "type": "boolean", "default": true, "description": "Steer the child's permission, plan, and question gates to you as <cadencr-gate>." },
                    "completion": { "type": "boolean", "default": true, "description": "One <cadencr-reply> with the child's texts for the initial request, once background work and scheduled wakes settle. A new prompt or the 2 h limit can end it early as status=waiting." },
                    "merge": { "type": "boolean", "default": false, "description": "Needs branch {mode:new_worktree, base}. CadencR adds worker rules and your task to initial_message, merges the child's branch into base when it ends, and sends one <cadencr-reply> once all such children settled." },
                    "stop": { "type": "boolean", "description": "Reply status=stopped on a user stop. Not with merge." }
                },
                "description": "Reactive; do not poll. Without follow, only gates are followed. A child stop is not a failure: without stop, completion stays armed for a later resumed result."
            },
            "link_to_current_session": { "type": "boolean", "description": "Legacy alias of follow.gates, read only without follow." },
            "await_result": { "type": "boolean", "default": false, "description": "Legacy alias of follow.completion, read only without follow." }
        },
        "required": ["title"]
    })
}

fn model_description(providers: &[Provider]) -> String {
    let valid_provider_ids = || {
        providers
            .iter()
            .filter_map(|metadata| Some((metadata.provider_id, metadata.model_guidance?)))
    };
    let guidance = valid_provider_ids()
        .map(|(id, text)| format!("{id}: {text}"))
        .collect::<Vec<_>>()
        .join(" ");
    format!("Provider-specific model id. {guidance} Call project_list_agent_providers when unsure.")
}

#[cfg(test)]
mod tests {
    use super::{spawn_session_schema, Provider};
    use serde_json::json;

    #[test]
    fn spawn_lists_every_provider_in_order_but_only_available_guidance() {
        let schema = spawn_session_schema(&[
            Provider {
                provider_id: "second",
                model_guidance: Some("two"),
            },
            Provider {
                provider_id: "installed",
                model_guidance: None,
            },
            Provider {
                provider_id: "first",
                model_guidance: Some("one"),
            },
        ]);
        let properties = &schema["properties"];
        assert_eq!(
            properties["provider"]["enum"],
            json!(["second", "installed", "first"])
        );
        assert_eq!(properties["model"]["description"],
            "Provider-specific model id. second: two first: one Call project_list_agent_providers when unsure.");
    }
}
