use std::collections::HashSet;
use std::time::Duration;

use tracing::{debug, warn};

use crate::domain::agents::adapter::{RuntimeSlashCommand, RuntimeSlashCommandKind};
use crate::domain::agents::runtime_adapter;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlashCommand {
    pub name: String,
    pub description: Option<String>,
    pub kind: SlashCommandKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlashCommandKind {
    Command,
    Skill,
    /// A Cadencr virtual orchestration skill (`/cadencr:*`). Not installed on
    /// any provider — Cadencr surfaces it in the menu and expands it into the
    /// prompt at send time. The FE renders these specially and disables them
    /// when the project MCP they depend on is off.
    Cadencr,
}

impl From<RuntimeSlashCommandKind> for SlashCommandKind {
    fn from(kind: RuntimeSlashCommandKind) -> Self {
        match kind {
            RuntimeSlashCommandKind::Command => Self::Command,
            RuntimeSlashCommandKind::Skill => Self::Skill,
        }
    }
}

/// The resolved `/` catalog, plus why the provider's own commands are missing
/// from it when its discovery failed. The menu shows that error; built-in and
/// Cadencr entries stay usable either way.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ResolvedCommands {
    pub commands: Vec<SlashCommand>,
    pub error: Option<String>,
}

pub async fn resolve_commands(cwd: &str, provider: &str) -> ResolvedCommands {
    resolve_commands_for_profile(cwd, provider, None).await
}

pub async fn resolve_commands_for_profile(
    cwd: &str,
    provider: &str,
    profile: Option<&str>,
) -> ResolvedCommands {
    let Some(adapter) = runtime_adapter(provider) else {
        return ResolvedCommands::default();
    };

    const COMMANDS_TIMEOUT: Duration = Duration::from_secs(15);
    let (native, error) = match tokio::time::timeout(
        COMMANDS_TIMEOUT,
        adapter.runtime_slash_commands_for_profile(cwd, profile),
    )
    .await
    {
        Ok(Ok(commands)) => (commands, None),
        Ok(Err(error)) => {
            warn!(cwd, provider, error = %error, "failed to load commands from runtime provider");
            (
                Vec::new(),
                Some(format!("Provider commands could not be loaded: {error}")),
            )
        }
        Err(_) => {
            warn!(
                cwd,
                provider,
                timeout_secs = COMMANDS_TIMEOUT.as_secs(),
                "slash-command probe timed out"
            );
            (
                Vec::new(),
                Some(format!(
                    "Provider commands could not be loaded: discovery timed out after {} seconds",
                    COMMANDS_TIMEOUT.as_secs()
                )),
            )
        }
    };
    ResolvedCommands {
        commands: with_host_commands(provider, native),
        error,
    }
}

/// A live ACP list replaces the native portion of the menu. Host-owned
/// entries have the same precedence as in the initial command listing.
pub(crate) fn with_host_commands(
    provider: &str,
    native: Vec<RuntimeSlashCommand>,
) -> Vec<SlashCommand> {
    let mut commands = Vec::new();
    let mut seen = HashSet::new();
    merge_commands(&mut commands, &mut seen, builtin_commands(provider));
    merge_commands(&mut commands, &mut seen, orchestration_skill_commands());
    merge_commands(&mut commands, &mut seen, to_slash_commands(native));
    commands
}

/// Provider-specific built-in slash commands that aren't discovered through
/// filesystem scanning. Kept isolated per provider to avoid spreading
/// provider-specific branching through the generic resolver.
fn builtin_commands(provider: &str) -> Vec<SlashCommand> {
    let Some(adapter) = runtime_adapter(provider) else {
        return Vec::new();
    };
    let mut commands = Vec::new();
    if adapter.supports_builtin_compact_command() {
        commands.push(compact_command());
    }
    commands.extend(to_slash_commands(adapter.builtin_slash_commands()));
    commands
}

fn compact_command() -> SlashCommand {
    SlashCommand {
        name: "compact".to_string(),
        description: Some(
            "Compact the conversation, freeing context while keeping a summary".to_string(),
        ),
        kind: SlashCommandKind::Command,
    }
}

/// Cadencr's virtual `/cadencr:*` orchestration skills as menu entries. Sourced
/// from the single catalog in `domain::agents::orchestration_skills`.
fn orchestration_skill_commands() -> Vec<SlashCommand> {
    crate::domain::agents::orchestration_skills::ORCHESTRATION_SKILLS
        .iter()
        .map(|skill| SlashCommand {
            name: skill.command(),
            description: Some(skill.description.to_string()),
            kind: SlashCommandKind::Cadencr,
        })
        .collect()
}

fn to_slash_commands(commands: Vec<RuntimeSlashCommand>) -> impl Iterator<Item = SlashCommand> {
    commands.into_iter().map(|command| SlashCommand {
        name: command.name,
        description: command.description,
        kind: command.kind.into(),
    })
}

fn merge_commands(
    resolved: &mut Vec<SlashCommand>,
    seen: &mut HashSet<String>,
    candidates: impl IntoIterator<Item = SlashCommand>,
) {
    for command in candidates {
        if seen.insert(command.name.clone()) {
            debug!(name = %command.name, "resolved slash command");
            resolved.push(command);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::{builtin_commands, merge_commands, SlashCommand, SlashCommandKind};

    #[test]
    fn builtin_commands_injects_compact_for_supported_providers() {
        for provider in [
            crate::domain::agents::opencode::PROVIDER_ID,
            crate::domain::agents::providers::CODEX_PROVIDER_ID,
        ] {
            let commands = builtin_commands(provider);
            assert!(commands.iter().any(|command| command.name == "compact"));
        }
    }

    #[test]
    fn builtin_commands_is_empty_for_other_providers() {
        assert!(builtin_commands("openai").is_empty());
    }

    #[test]
    fn builtin_commands_injects_codex_app_commands() {
        let commands = builtin_commands(crate::domain::agents::providers::CODEX_PROVIDER_ID);
        let names = commands
            .iter()
            .map(|command| command.name.as_str())
            .collect::<Vec<_>>();

        assert_eq!(
            names,
            vec![
                "compact",
                "feedback",
                "goal",
                "mcp",
                "plan-mode",
                "review",
                "status"
            ]
        );
    }

    #[tokio::test]
    async fn failed_profile_discovery_keeps_the_builtin_menu_and_reports_the_error() {
        let commands = super::resolve_commands_for_profile(
            "/repo",
            crate::domain::agents::providers::CODEX_PROVIDER_ID,
            Some("missing-profile"),
        )
        .await;

        assert!(commands.error.unwrap().contains("missing-profile"));
        let review = commands
            .commands
            .iter()
            .find(|command| command.name == "review")
            .unwrap();
        assert_eq!(
            review.description.as_deref(),
            Some("Review the current code changes")
        );
        assert_eq!(review.kind, SlashCommandKind::Command);
        assert!(commands
            .commands
            .iter()
            .any(|command| command.name == "cadencr:review"));
    }

    #[tokio::test]
    async fn unknown_provider_does_not_use_local_filesystem_discovery() {
        let temp = tempfile::TempDir::new().unwrap();
        let commands_dir = temp.path().join(".opencode/commands");
        std::fs::create_dir_all(&commands_dir).unwrap();
        std::fs::write(
            commands_dir.join("leaked.md"),
            "---\ndescription: leaked\n---\n",
        )
        .unwrap();

        let resolved = super::resolve_commands(temp.path().to_str().unwrap(), "unknown").await;

        assert!(resolved.commands.is_empty());
        assert!(resolved.error.is_none());
    }

    #[tokio::test]
    async fn codex_provider_does_not_scan_foreign_local_command_roots() {
        let temp = tempfile::TempDir::new().unwrap();
        std::fs::create_dir_all(temp.path().join(".git")).unwrap();
        let opencode_commands = temp.path().join(".opencode/commands");
        std::fs::create_dir_all(&opencode_commands).unwrap();
        std::fs::write(opencode_commands.join("item-add.md"), "OpenCode only").unwrap();

        let commands = super::resolve_commands(
            temp.path().to_str().unwrap(),
            crate::domain::agents::providers::CODEX_PROVIDER_ID,
        )
        .await
        .commands;

        assert!(commands.iter().any(|command| command.name == "compact"));
        assert!(!commands.iter().any(|command| command.name == "item-add"));
    }

    #[test]
    fn orchestration_skill_commands_are_namespaced_cadencr_kind() {
        let skills = super::orchestration_skill_commands();
        let names = skills
            .iter()
            .map(|command| command.name.clone())
            .collect::<Vec<_>>();
        let expected = crate::domain::agents::orchestration_skills::ORCHESTRATION_SKILLS
            .iter()
            .map(|skill| skill.command())
            .collect::<Vec<_>>();
        assert_eq!(names, expected);
        assert!(skills
            .iter()
            .all(|c| matches!(c.kind, SlashCommandKind::Cadencr)));
    }

    #[tokio::test]
    async fn resolve_commands_includes_virtual_skills_for_a_real_provider() {
        let temp = tempfile::TempDir::new().unwrap();
        let commands = super::resolve_commands(
            temp.path().to_str().unwrap(),
            crate::domain::agents::providers::CODEX_PROVIDER_ID,
        )
        .await
        .commands;
        assert!(commands
            .iter()
            .any(|c| c.name == "cadencr:status" && matches!(c.kind, SlashCommandKind::Cadencr)));
    }

    #[test]
    fn native_replacement_keeps_host_commands_and_their_kind() {
        use crate::domain::agents::adapter::{RuntimeSlashCommand, RuntimeSlashCommandKind};
        let provider = crate::domain::agents::opencode::PROVIDER_ID;
        let native = ["cadencr:review", "compact", "live"].map(|name| RuntimeSlashCommand {
            name: name.into(),
            description: None,
            kind: RuntimeSlashCommandKind::Command,
        });
        let menu = super::with_host_commands(provider, native.to_vec());
        let host = super::with_host_commands(provider, Vec::new());
        assert_eq!(menu.len(), host.len() + 1);
        assert!(menu.starts_with(&host));
        assert_eq!(menu.last().unwrap().name, "live");
        assert!(host
            .iter()
            .any(|c| c.name == "cadencr:review" && c.kind == SlashCommandKind::Cadencr));
    }

    #[test]
    fn merge_commands_keeps_first_description() {
        let mut resolved = vec![SlashCommand {
            name: "review".to_string(),
            description: Some("OpenCode review".to_string()),
            kind: SlashCommandKind::Command,
        }];
        let mut seen = HashSet::from(["review".to_string()]);

        merge_commands(
            &mut resolved,
            &mut seen,
            vec![SlashCommand {
                name: "review".to_string(),
                description: Some("Fallback review".to_string()),
                kind: SlashCommandKind::Skill,
            }],
        );

        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].description.as_deref(), Some("OpenCode review"));
    }
}

#[cfg(test)]
mod claude_menu_tests {
    use std::path::Path;

    use super::{with_host_commands, SlashCommand, SlashCommandKind};
    use crate::assembly::claude_code::{ClaudeCodeAdapter, HOST};
    use crate::domain::agents::adapter::AgentRuntimeAdapter;
    use crate::domain::agents::claude_code::{profiles, PROVIDER_ID};

    /// An adapter whose cached CLI list holds `names`, with the profile `test`
    /// reading `config` as its Claude folder.
    async fn adapter_with_cli_commands(config: &Path, names: &[&str]) -> ClaudeCodeAdapter {
        let env = [("CLAUDE_CONFIG_DIR".into(), config.display().to_string())].into();
        profiles::upsert_profile("test", &env).await.unwrap();
        let adapter = ClaudeCodeAdapter::new(&HOST);
        let command = |name: &&str| claude_agent_sdk_rs::SlashCommand {
            name: (*name).to_string(),
            description: Some("from the CLI".to_string()),
        };
        adapter.seed_commands_for_tests(names.iter().map(command).collect());
        adapter
    }

    fn write(path: &Path, description: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("---\ndescription: {description}\n---\nBody")).unwrap();
    }

    async fn menu(adapter: &impl AgentRuntimeAdapter, cwd: &Path) -> Vec<SlashCommand> {
        let native = adapter
            .runtime_slash_commands_for_profile(cwd.to_str().unwrap(), Some("test"))
            .await
            .unwrap();
        with_host_commands(PROVIDER_ID, native)
    }

    fn entry<'a>(menu: &'a [SlashCommand], name: &str) -> &'a SlashCommand {
        let named: Vec<_> = menu.iter().filter(|command| command.name == name).collect();
        assert_eq!(named.len(), 1, "{name} must be offered exactly once");
        named[0]
    }

    #[tokio::test]
    async fn menu_tells_skills_from_commands_and_keeps_builtins_as_commands() {
        let root = tempfile::TempDir::new().unwrap();
        let config = root.path().join("config");
        let cwd = root.path().join("repo");
        write(&config.join("skills/user-skill/SKILL.md"), "user skill");
        write(
            &cwd.join(".claude/skills/repo-skill/SKILL.md"),
            "repo skill",
        );
        write(
            &cwd.join(".claude/commands/repo-command.md"),
            "repo command",
        );
        let adapter =
            adapter_with_cli_commands(&config, &["user-skill", "compact", "unknown-to-the-scan"])
                .await;
        let menu = menu(&adapter, &cwd).await;
        let native: Vec<_> = menu
            .iter()
            .filter(|command| command.kind != SlashCommandKind::Cadencr)
            .map(|command| (command.name.as_str(), command.kind))
            .collect();
        assert_eq!(
            native,
            [
                ("user-skill", SlashCommandKind::Skill),
                ("repo-skill", SlashCommandKind::Skill),
                ("repo-command", SlashCommandKind::Command),
                ("compact", SlashCommandKind::Command),
                ("unknown-to-the-scan", SlashCommandKind::Command),
            ]
        );
        assert_eq!(
            entry(&menu, "user-skill").description.as_deref(),
            Some("user skill")
        );
    }

    /// The CLI list is cached for the process; the scan runs on every listing.
    #[tokio::test]
    async fn a_cached_cli_list_never_turns_a_skill_back_into_a_command() {
        let cwd = tempfile::TempDir::new().unwrap();
        let name = "cadencr-test-late-skill";
        let adapter = adapter_with_cli_commands(&cwd.path().join("config"), &[name]).await;
        assert_eq!(
            entry(&menu(&adapter, cwd.path()).await, name).kind,
            SlashCommandKind::Command,
            "nobody can classify it before it is on disk"
        );

        write(
            &cwd.path().join(format!(".claude/skills/{name}/SKILL.md")),
            "late",
        );
        for _ in 0..2 {
            assert_eq!(
                entry(&menu(&adapter, cwd.path()).await, name).kind,
                SlashCommandKind::Skill
            );
        }
    }
}
