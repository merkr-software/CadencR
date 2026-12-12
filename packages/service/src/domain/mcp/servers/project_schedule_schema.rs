use serde_json::{json, Value};

use crate::domain::schedules::condition::{DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS};
use crate::domain::schedules::recurrence::MIN_INTERVAL_SECONDS;

pub(super) fn description(name: &str) -> &'static str {
    match name {
        "project_create_schedule" => "Schedule a prompt sent back into this conversation later (or, with node, starting a new conversation on another machine): once, every N seconds, or daily/weekly/monthly at a local time. A condition sends it only when a shell command fails (non-zero exit); the command runs in this conversation's working copy at each evaluation and its output is appended to the prompt. Evaluations are skipped while this agent is working or waiting on the user. The user manages schedules in CadencR's Schedules view: tell them what you scheduled.",
        "project_list_schedules" => "List the schedules delivering into this conversation, yours or the user's, and those you created to run on another machine: id, rule, condition, paused/completed state, next run, and last outcome.",
        "project_update_schedule" => "Change a schedule of this conversation; only the fields you pass change. A new recurrence is planned from now; otherwise the next run stays. Run history is kept. Tell the user what you changed.",
        "project_delete_schedule" => "Permanently delete a schedule of this conversation, e.g. once its watched condition is fixed for good or the user asks. To pause, prefer project_update_schedule with enabled=false. Tell the user what you deleted.",
        _ => "Manage schedules that deliver into this conversation.",
    }
}

pub(super) fn schema(name: &str) -> Value {
    match name {
        "project_create_schedule" => create_schema(),
        "project_update_schedule" => update_schema(),
        "project_delete_schedule" => json!({
            "type": "object",
            "properties": { "schedule_id": schedule_id_property() },
            "required": ["schedule_id"]
        }),
        _ => json!({ "type": "object", "properties": {} }),
    }
}

/// Flat on purpose, like `project_spawn_session`: a `oneOf` per recurrence
/// kind would be more precise, but MCP clients generate far worse arguments
/// for unions than for one object with documented, kind-specific fields. The
/// save path rejects fields that don't match the kind.
fn create_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "prompt": { "type": "string", "description": "Message delivered when it fires: instructions to your future self saying what to check and do." },
            "name": { "type": "string", "description": "Label in the Schedules list; defaults to the prompt's first line." },
            "recurrence": recurrence_schema(
                "When it fires (with a condition: when the command is evaluated).",
                "the user's machine timezone",
            ),
            "condition": condition_schema("Deliver only when this command exits non-zero; omit to always deliver."),
            "model": { "type": "string", "description": "Model of the scheduled turn; defaults to the conversation's current one." },
            "thinking_level": { "type": "string", "description": "Thinking level of the scheduled turn." },
            "permission_mode": { "type": "string", "description": "Collaboration mode of the scheduled turn, e.g. default, plan." },
            "node": { "type": "string", "description": "Run on another machine of the mesh: its id, or \"auto\" to let placement pick at each run. Each run then starts a new conversation of this project there, with prompt as its first message (not this conversation); a machine offline at that time gets it once back online. Not with condition." }
        },
        "required": ["prompt", "recurrence"]
    })
}

/// Patch semantics: an absent field keeps its stored value. Clearing is spelled
/// explicitly (`remove_condition`, an empty pin) rather than with `null`,
/// which several MCP clients can't express in a typed schema.
fn update_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "schedule_id": schedule_id_property(),
            "prompt": { "type": "string", "description": "New message delivered when it fires." },
            "name": { "type": "string", "description": "New label; an empty string falls back to the prompt's first line." },
            "recurrence": recurrence_schema(
                "Replacement rule, given whole (not merged).",
                "the current rule's timezone",
            ),
            "condition": condition_schema("Replacement condition."),
            "remove_condition": { "type": "boolean", "description": "true removes the condition so it always delivers; not with condition." },
            "enabled": { "type": "boolean", "description": "false pauses, true resumes." },
            "model": { "type": "string", "description": "Model of the scheduled turn; an empty string goes back to the conversation's current one." },
            "thinking_level": { "type": "string", "description": "Thinking level of the scheduled turn; an empty string clears it." },
            "permission_mode": { "type": "string", "description": "Collaboration mode of the scheduled turn, e.g. default, plan; an empty string clears it." },
            "node": { "type": "string", "description": "Only for a schedule created with node: another machine's id, \"auto\", or an empty string to start its conversations on this machine." }
        },
        "required": ["schedule_id"]
    })
}

fn schedule_id_property() -> Value {
    json!({ "type": "number", "description": "Schedule id from project_create_schedule or project_list_schedules." })
}

/// One description spells out which field each kind reads, so the fields
/// themselves stay bare. `timezone_default` says what an omitted `timezone`
/// falls back to.
fn recurrence_schema(description: &str, timezone_default: &str) -> Value {
    json!({
        "type": "object",
        "description": format!("{description} kind picks the fields: once run_at (future ISO-8601 instant with offset, e.g. 2026-10-17T09:00:00+02:00); interval interval_seconds (at least {MIN_INTERVAL_SECONDS}); daily time_of_day (local HH:MM, 24h); weekly time_of_day and weekdays (ISO, 1 = Monday .. 7 = Sunday); monthly time_of_day and day_of_month (1-31, clamped to shorter months' last day). timezone: IANA zone of time_of_day, default {timezone_default}."),
        "properties": {
            "kind": { "type": "string", "enum": ["once", "interval", "daily", "weekly", "monthly"] },
            "run_at": { "type": "string" },
            "interval_seconds": { "type": "number" },
            "time_of_day": { "type": "string" },
            "weekdays": { "type": "array", "items": { "type": "number" } },
            "day_of_month": { "type": "number" },
            "timezone": { "type": "string" }
        },
        "required": ["kind"]
    })
}

fn condition_schema(description: &str) -> Value {
    json!({
        "type": "object",
        "description": description,
        "properties": {
            "command": { "type": "string", "description": "Non-interactive command run by the user's login shell in this conversation's working directory, e.g. `pnpm test`." },
            "timeout_seconds": { "type": "number", "description": format!("1-{MAX_TIMEOUT_SECONDS}, default {DEFAULT_TIMEOUT_SECONDS}; past it the evaluation is reported as an error.") }
        },
        "required": ["command"]
    })
}
