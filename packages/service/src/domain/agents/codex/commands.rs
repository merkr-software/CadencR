use codex_app_server_sdk_rs::{CodexAppServerClient, CodexCommandKind};

use super::runtime_error::map_sdk_error;
use super::timeouts::{with_probe_timeout, PROBE_TIMEOUT};
use super::{spawn_options::app_server_spawn_options, CodexAdapter};
use crate::domain::agents::adapter::{
    AgentRuntimeAdapter, RuntimeError, RuntimeSlashCommand, RuntimeSlashCommandKind,
};

/// Hand-maintained: Codex's app-server protocol has no `commands/list` RPC
/// (verified via `codex app-server generate-json-schema`), so we can't
/// discover these the way we do Claude Code's built-ins.
pub(super) fn builtin_commands() -> Vec<RuntimeSlashCommand> {
    [
        (
            "feedback",
            "Open a form to send feedback about the current Codex session",
        ),
        ("goal", "set or view the goal for a long-running task"),
        (
            "mcp",
            "Show configured Model Context Protocol servers and tools",
        ),
        (
            "plan-mode",
            "Ask Codex to plan first and wait for approval before editing",
        ),
        ("review", "Review the current code changes"),
        ("status", "Show Codex session and environment status"),
    ]
    .into_iter()
    .map(|(name, description)| RuntimeSlashCommand {
        name: name.to_string(),
        description: Some(description.to_string()),
        kind: RuntimeSlashCommandKind::Command,
    })
    .collect()
}

pub(super) async fn runtime_slash_commands(
    adapter: &CodexAdapter,
    cwd: &str,
    profile: Option<&str>,
) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
    let resolved = adapter
        .resolve_profile(profile, std::path::Path::new(cwd))
        .await?
        .expect("Codex always resolves a default profile");
    let secrets = super::app_server_failure::secrets(Some(&resolved.env));
    let client = CodexAppServerClient::spawn_with_options(app_server_spawn_options(
        Some(resolved.env),
        resolved.env_unset,
        Some(cwd.into()),
    ))
    .await
    .map_err(map_sdk_error)?;
    let result = async {
        client
            .initialize_with_timeout(PROBE_TIMEOUT)
            .await
            .map_err(map_sdk_error)?;
        with_probe_timeout("Codex skills/list", client.list_commands_in_directory(cwd)).await
    }
    .await;
    client.shutdown().await;
    Ok(result
        .map_err(|error| super::app_server_failure::explain(&client, error, &secrets))?
        .into_iter()
        .map(|command| RuntimeSlashCommand {
            name: command.name,
            description: command.description,
            kind: match command.kind {
                CodexCommandKind::Command => RuntimeSlashCommandKind::Command,
                CodexCommandKind::Skill => RuntimeSlashCommandKind::Skill,
            },
        })
        .collect())
}
