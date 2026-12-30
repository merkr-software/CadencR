use std::ffi::OsString;
use std::path::Path;
use std::process::ExitCode;

use agent_client_protocol::schema::v1::SessionConfigOption;
use cadencr_provider_sdk::{
    CadencrProvider, ConversationHistory, HostIntegration, ProviderError, QuotaReport,
    ResumeCommand, SlashCommand, UpdateReport, SESSION_ID_PLACEHOLDER,
};

use crate::conversations::SavedConversations;
use crate::{catalog, cli, quota, relay, updates};

pub struct AntigravityProvider;

impl CadencrProvider for AntigravityProvider {
    fn models(
        &self,
        cwd: &Path,
        _provider_args: &[OsString],
    ) -> Result<Vec<SessionConfigOption>, ProviderError> {
        let binary = cli::resolve()?;
        let model = match cadencr_provider_sdk::deferred_model_option() {
            Some(model) => model,
            None => cli::runtime()?.block_on(catalog::discover(&binary, cwd))?,
        };
        Ok(vec![
            model,
            serde_json::from_value(crate::config::catalog_mode())?,
            serde_json::from_value(crate::access::AccessMode::Default.config_option())?,
        ])
    }

    fn slash_commands(&self, cwd: &Path) -> Result<Option<Vec<SlashCommand>>, ProviderError> {
        cli::resolve()?;
        let home = std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .filter(|home| home.is_absolute());
        Ok(Some(crate::slash_commands::commands(cwd, home.as_deref())?))
    }

    fn run_acp(&self, provider_args: &[OsString]) -> Result<ExitCode, ProviderError> {
        let binary = cli::resolve()?;
        let runtime = cli::runtime()?;
        let result = runtime.block_on(relay::run(&binary, provider_args));
        // Tokio stdin has a blocking reader that cannot be cancelled when
        // the agent or a signal closes the connection first.
        runtime.shutdown_timeout(cli::STDIN_SHUTDOWN);
        result
    }

    fn version(&self) -> &str {
        env!("CARGO_PKG_VERSION")
    }

    fn updates(&self) -> Result<Option<UpdateReport>, ProviderError> {
        cli::runtime()?.block_on(updates::report()).map(Some)
    }

    fn update(&self, target: Option<&str>) -> Result<Option<String>, ProviderError> {
        cli::runtime()?.block_on(updates::update(target))
    }

    fn quota(&self) -> Result<QuotaReport, ProviderError> {
        cli::runtime()?.block_on(quota::report())
    }

    fn conversation_history(&self) -> Option<&dyn ConversationHistory> {
        Some(&SavedConversations)
    }

    fn host_integration(&self) -> Result<Option<HostIntegration>, ProviderError> {
        Ok(Some(
            HostIntegration::builder()
                .compact_command("compact")
                .exclude_launcher_ports(true)
                .manual_update_checks(true)
                .worktree_config_paths(
                    [
                        "AGENTS.md",
                        "GEMINI.md",
                        ".agents/agents",
                        ".agents/hooks.json",
                        ".agents/mcp_config.json",
                        ".agents/plugins",
                        ".agents/rules",
                        ".agents/skills",
                    ]
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
                )
                .resume_command(
                    ResumeCommand::builder()
                        .program(cli::BINARY)
                        .args(vec!["--conversation".into(), SESSION_ID_PLACEHOLDER.into()])
                        .build(),
                )
                .build(),
        ))
    }
}
