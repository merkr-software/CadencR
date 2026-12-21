use cadencr_agent_api::adapter::{RuntimeSlashCommand, RuntimeSlashCommandKind};
use serde_json::Value;

/// Parse the `availableCommands` array off a `session/update` body
/// into the provider-neutral runtime shape. Reused by
/// `event_loop_state` (to mirror the parsed catalog through the
/// provider hook) and by `opencode::commands::probe_inner` (to parse
/// the same notification when the ephemeral refresh probe receives
/// it directly off the broadcast channel).
pub fn parse_available_commands(body: &Value) -> Vec<RuntimeSlashCommand> {
    body.get("availableCommands")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(parse_available_command).collect())
        .unwrap_or_default()
}

fn parse_available_command(value: &Value) -> Option<RuntimeSlashCommand> {
    let name = value.get("name").and_then(Value::as_str)?.to_string();
    let description = value
        .get("description")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let kind = match value.pointer("/_meta/cadencr/kind").and_then(Value::as_str) {
        Some("skill") => RuntimeSlashCommandKind::Skill,
        _ => RuntimeSlashCommandKind::Command,
    };
    Some(RuntimeSlashCommand {
        name,
        description,
        kind,
    })
}
