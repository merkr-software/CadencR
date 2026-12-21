use std::path::Path;

use claude_agent_sdk_rs::commands::{synced_skill_names, CatalogCommand, CatalogCommandKind};

use crate::domain::agents::adapter::{RuntimeError, RuntimeSlashCommand, RuntimeSlashCommandKind};

use super::runtime_error::map_sdk_error;
use super::ClaudeCodeAdapter;

impl ClaudeCodeAdapter {
    /// Commands of `cwd` under `profile` (none: the active one), whose config
    /// dir holds the user-level commands, skills and plugins.
    pub(super) async fn discover_runtime_slash_commands(
        &self,
        cwd: &str,
        profile: Option<&str>,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        let config_dir = super::config_dir::for_profile(profile)
            .map_err(|error| RuntimeError::new(error.to_string()))?;
        // Filesystem entries are cwd-specific and re-scanned per call;
        // built-ins are cwd-invariant and cached. The two probes are
        // independent, so run them concurrently.
        let (filesystem, mut cli) = tokio::join!(
            claude_agent_sdk_rs::list_filesystem_commands(cwd, Some(&config_dir)),
            self.load_builtin_slash_commands(),
        );
        mark_synced_skills(&config_dir, &mut cli)?;
        Ok(merge_catalog(filesystem.map_err(map_sdk_error)?, cli))
    }

    pub(super) fn slash_commands_cell(&self) -> &std::sync::RwLock<Vec<RuntimeSlashCommand>> {
        self.cached_slash_commands
            .get_or_init(|| std::sync::RwLock::new(Vec::new()))
    }

    /// Probe the CLI for its built-in slash commands once per process
    /// (retrying on empty results) and return the cached list. The SDK call
    /// is infallible — empty is the only "failure" mode we observe here.
    pub(super) async fn load_builtin_slash_commands(&self) -> Vec<RuntimeSlashCommand> {
        let mut guard = self.slash_commands_probe_state.lock().await;
        if !guard.live {
            let live: Vec<RuntimeSlashCommand> = claude_agent_sdk_rs::list_builtin_commands(None)
                .await
                .into_iter()
                .map(sdk_slash_to_runtime)
                .collect();
            if live.is_empty() {
                tracing::warn!(
                    "Claude Code CLI returned empty built-in slash-command list; will retry"
                );
            } else if let Ok(mut cached) = self.slash_commands_cell().write() {
                *cached = live;
                guard.live = true;
            }
        }
        drop(guard);
        self.slash_commands_cell()
            .read()
            .map(|commands| commands.clone())
            .unwrap_or_default()
    }
}

/// Skills synced from claude.ai are only in the CLI's list, which does not say
/// they are skills. Marked on each listing: the cached list serves every
/// profile, and each profile has its own synced skills.
fn mark_synced_skills(
    config_dir: &Path,
    cli: &mut [RuntimeSlashCommand],
) -> Result<(), RuntimeError> {
    let listed = cli.iter().map(|command| command.name.as_str()).collect();
    let synced = synced_skill_names(config_dir, &listed).map_err(map_sdk_error)?;
    for command in cli {
        if synced.contains(&command.name) {
            command.kind = RuntimeSlashCommandKind::Skill;
        }
    }
    Ok(())
}

/// Filesystem entries come first so `resolve_commands`'s downstream first-seen
/// dedup keeps user-defined entries over identically-named ones from the CLI.
/// The CLI also lists the user's skills, without saying they are skills: the
/// same order keeps the kind the scan found.
fn merge_catalog(
    filesystem: Vec<CatalogCommand>,
    cli: Vec<RuntimeSlashCommand>,
) -> Vec<RuntimeSlashCommand> {
    filesystem
        .into_iter()
        .map(|command| RuntimeSlashCommand {
            name: command.name,
            description: command.description,
            kind: match command.kind {
                CatalogCommandKind::Command => RuntimeSlashCommandKind::Command,
                CatalogCommandKind::Skill => RuntimeSlashCommandKind::Skill,
            },
        })
        .chain(cli)
        .collect()
}

/// The CLI's `initialize` answer lists commands and skills together and never
/// says which is which, so its entries are commands until the scan knows better.
fn sdk_slash_to_runtime(command: claude_agent_sdk_rs::SlashCommand) -> RuntimeSlashCommand {
    RuntimeSlashCommand {
        name: command.name,
        description: command.description,
        kind: RuntimeSlashCommandKind::Command,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::super::test_support::new_test_adapter;
    use super::super::{ClaudeCodeAdapter, PROVIDER_ID};
    use super::{mark_synced_skills, merge_catalog, sdk_slash_to_runtime};
    use crate::domain::agents::adapter::RuntimeSlashCommand;
    use crate::domain::ws_session::slash_commands::{
        with_host_commands, SlashCommand, SlashCommandKind,
    };

    fn write(path: &Path, description: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("---\ndescription: {description}\n---\nBody")).unwrap();
    }

    fn cli_entries(names: &[&str]) -> Vec<RuntimeSlashCommand> {
        names
            .iter()
            .map(|name| {
                sdk_slash_to_runtime(claude_agent_sdk_rs::SlashCommand {
                    name: (*name).to_string(),
                    description: Some("from the CLI".to_string()),
                })
            })
            .collect()
    }

    async fn adapter_with_cli_cache(names: &[&str]) -> ClaudeCodeAdapter {
        let adapter = new_test_adapter();
        *adapter.slash_commands_cell().write().unwrap() = cli_entries(names);
        adapter.slash_commands_probe_state.lock().await.live = true;
        adapter
    }

    async fn menu(adapter: &ClaudeCodeAdapter, cwd: &Path) -> Vec<SlashCommand> {
        let native = adapter
            .discover_runtime_slash_commands(cwd.to_str().unwrap(), None)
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
        let scanned =
            claude_agent_sdk_rs::list_filesystem_commands(cwd.to_str().unwrap(), Some(&config))
                .await
                .unwrap();
        let cli = cli_entries(&["user-skill", "compact", "unknown-to-the-scan"]);

        let menu = with_host_commands(PROVIDER_ID, merge_catalog(scanned, cli));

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

    #[test]
    fn synced_skills_change_kinds_and_never_the_entries() {
        use SlashCommandKind::{Command, Skill};
        let config = tempfile::TempDir::new().unwrap();
        let names = [
            "docx",
            "deep-research",
            "anthropic-skills:deep-research",
            "someplugin:docx",
            "compact",
        ];
        let listing = || {
            let mut cli = cli_entries(&names);
            mark_synced_skills(config.path(), &mut cli).unwrap();
            let menu = with_host_commands(PROVIDER_ID, merge_catalog(Vec::new(), cli));
            menu.into_iter()
                .filter(|command| command.kind != SlashCommandKind::Cadencr)
                .map(|command| (command.name, command.kind))
                .collect::<Vec<_>>()
        };
        let expected = |kinds: [SlashCommandKind; 5]| {
            names
                .map(str::to_string)
                .into_iter()
                .zip(kinds)
                .collect::<Vec<_>>()
        };

        assert_eq!(listing(), expected([Command; 5]));
        for skill in ["docx", "deep-research", "not-listed-by-the-cli", ".staging"] {
            let file = format!("skills/synced/bucket/{skill}/SKILL.md");
            write(&config.path().join(file), "synced");
        }
        assert_eq!(
            listing(),
            expected([Skill, Command, Skill, Command, Command])
        );
    }

    /// The CLI list is cached for the process; the scan runs on every listing.
    #[tokio::test]
    async fn a_cached_cli_list_never_turns_a_skill_back_into_a_command() {
        let cwd = tempfile::TempDir::new().unwrap();
        let name = "cadencr-test-late-skill";
        let adapter = adapter_with_cli_cache(&[name]).await;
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
