use std::path::Path;

use claude_agent_sdk_rs::commands::{synced_skill_names, CatalogCommand, CatalogCommandKind};

use cadencr_agent_api::adapter::{RuntimeError, RuntimeSlashCommand, RuntimeSlashCommandKind};

use super::runtime_error::map_sdk_error;
use super::{Catalogs, ClaudeCodeAdapter};

impl ClaudeCodeAdapter {
    /// Commands of `cwd` under `profile` (none: the active one), whose config
    /// dir holds the user-level commands, skills and plugins.
    pub(super) async fn discover_runtime_slash_commands(
        &self,
        cwd: &str,
        profile: Option<&str>,
    ) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
        let config_dir = (self.host.config_dir)(profile).map_err(RuntimeError::new)?;
        // Filesystem entries are cwd-specific and re-scanned per call;
        // built-ins are cwd-invariant and cached. The two probes are
        // independent, so run them concurrently.
        let (filesystem, mut cli) = tokio::join!(
            claude_agent_sdk_rs::list_filesystem_commands(cwd, Some(&config_dir)),
            self.catalogs.load_builtin_slash_commands(),
        );
        mark_synced_skills(&config_dir, &mut cli)?;
        Ok(merge_catalog(filesystem.map_err(map_sdk_error)?, cli))
    }

    #[cfg(feature = "test-support")]
    pub fn seed_commands_for_tests(&self, commands: Vec<claude_agent_sdk_rs::SlashCommand>) {
        self.catalogs
            .cached_slash_commands
            .set(commands.into_iter().map(sdk_slash_to_runtime).collect())
            .expect("command cache already populated");
    }
}

impl Catalogs {
    /// Share the first nonempty list. Each caller gets a copy because a
    /// profile's synced skills can change the kind of individual commands.
    pub(super) async fn load_builtin_slash_commands(&self) -> Vec<RuntimeSlashCommand> {
        self.cached_slash_commands
            .get_or_try_init(|| async {
                let commands = claude_agent_sdk_rs::list_builtin_commands(None).await;
                if commands.is_empty() {
                    tracing::warn!(
                        "Claude Code CLI returned empty built-in slash-command list; will retry"
                    );
                    return Err(());
                }
                Ok(commands.into_iter().map(sdk_slash_to_runtime).collect())
            })
            .await
            .cloned()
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
    use super::{mark_synced_skills, merge_catalog, sdk_slash_to_runtime, RuntimeSlashCommandKind};

    #[test]
    fn synced_skills_change_kinds_and_never_the_entries() {
        use RuntimeSlashCommandKind::{Command, Skill};
        let config = tempfile::TempDir::new().unwrap();
        let names = [
            "docx",
            "deep-research",
            "anthropic-skills:deep-research",
            "someplugin:docx",
            "compact",
        ];
        let listing = || {
            let mut cli: Vec<_> = names
                .into_iter()
                .map(|name| {
                    sdk_slash_to_runtime(claude_agent_sdk_rs::SlashCommand {
                        name: name.into(),
                        description: None,
                    })
                })
                .collect();
            mark_synced_skills(config.path(), &mut cli).unwrap();
            merge_catalog(Vec::new(), cli)
                .into_iter()
                .map(|command| (command.name, command.kind))
                .collect::<Vec<_>>()
        };
        let expected = |kinds: [RuntimeSlashCommandKind; 5]| {
            names
                .map(str::to_string)
                .into_iter()
                .zip(kinds)
                .collect::<Vec<_>>()
        };

        assert_eq!(listing(), expected([Command; 5]));
        for skill in ["docx", "deep-research", "not-listed-by-the-cli", ".staging"] {
            let file = format!("skills/synced/bucket/{skill}/SKILL.md");
            let file = config.path().join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "synced").unwrap();
        }
        assert_eq!(
            listing(),
            expected([Skill, Command, Skill, Command, Command])
        );
    }
}
