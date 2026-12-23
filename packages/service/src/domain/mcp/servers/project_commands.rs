use serde_json::Value;

/// The service links the project command implementation. The host retains
/// ownership of the tool list, source identity and all dispatch decisions.
pub struct ProjectCommands {
    pub schema: fn(&str) -> (&'static str, Value),
    pub send_message_schema: fn(&str) -> Value,
    pub spawn_arguments: fn(&Value) -> Vec<(&'static str, Value)>,
    pub local_branch_mode: fn(Option<&str>, bool) -> Result<&'static str, String>,
}

#[linkme::distributed_slice]
pub static PROJECT_COMMANDS: [ProjectCommands];

pub(in crate::domain::mcp) fn project_commands() -> &'static ProjectCommands {
    let [commands] = &PROJECT_COMMANDS[..] else {
        panic!("link exactly one project MCP implementation through cadencr_service");
    };
    commands
}
