//! Starting the Claude Code CLI for a runtime spawn.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{atomic::AtomicBool, Arc};

use serde_json::Value;

use super::cli_model::CliModelResolver;
use super::env_defaults::{inherited, with_todo_tools};
use super::prompt_receipts::ClaudePromptReceipts;
use super::runtime_error::map_sdk_error;
use super::session::{map_permission_mode, ClaudeCanUseToolAdapter, ClaudeCodeSession};
use super::stream_stall::with_stall_timeout;
use super::ClaudeCodeAdapter;
use super::ClaudeHost;
use cadencr_agent_api::adapter::{
    AgentRuntimeSession, RuntimeError, RuntimeMcpServerConfig, RuntimePermissionMode,
    RuntimePurpose, RuntimeSpawnConfig, RuntimeToolBarrier,
};
use cadencr_agent_api::response_style::response_style_instruction;

/// Built-in Claude Code tools a session does not offer the model
/// (`--disallowedTools`); each one's definition rides in every request.
/// Cadencr has its own review, agent listing and orchestration surfaces, so
/// these three only cost tokens (about 3.6K per request together).
const EXCLUDED_BUILT_IN_TOOLS: &[&str] = &["ReportFindings", "ListAgents", "Workflow"];

impl ClaudeCodeAdapter {
    /// Start the CLI with `first_prompt`, or idle until its first input when
    /// there is none (a prewarm: nothing reaches the model before then).
    pub(super) async fn start_session(
        &self,
        first_prompt: Option<Value>,
        config: RuntimeSpawnConfig,
    ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
        // Resolved under the profile env (not the effort-augmented one below),
        // the same cache key the settings catalog populated.
        let cli_models = self.catalogs.cli_model_resolver(config.env.clone()).await;
        let cwd = config.cwd.clone();
        let SpawnOptions {
            options,
            config_dir,
            automatic_mcp,
            tool_barrier,
        } = spawn_options(self.host, config, &cli_models);
        let owns_session = options.child_session.is_some();
        // A naming run leaves no transcript.
        let transcripts = config_dir
            .as_deref()
            .filter(|_| !options.no_session_persistence)
            .map(|config_dir| (self.host.transcripts_dir)(config_dir, &cwd));
        let prompt_suggestions = options.prompt_suggestions;
        let query = match first_prompt {
            Some(content) => claude_agent_sdk_rs::query(content, options).await,
            None => claude_agent_sdk_rs::query_idle(options).await,
        }
        .map_err(map_sdk_error)?;
        let note_commands = query
            .pid()
            .filter(|_| !owns_session)
            .map(|pid| (self.host.watch_processes)(pid, Box::pin(query.process_exited())));
        Ok(Box::new(ClaudeCodeSession {
            query,
            note_commands,
            automatic_mcp,
            turn_control: Default::default(),
            prompt_receipts: std::sync::Arc::new(ClaudePromptReceipts::default()),
            cwd,
            config_dir,
            cli_models,
            known_subagents: Vec::new(),
            stop_escalation: None,
            tool_barrier,
            transcripts,
            prompt_suggestions,
        }))
    }
}

/// Holds the CLI's tools on the session's barrier through Claude Code's
/// `PreToolUse` hook.
struct ClaudeToolBarrier(Arc<RuntimeToolBarrier>);

#[async_trait::async_trait]
impl claude_agent_sdk_rs::PreToolUse for ClaudeToolBarrier {
    async fn before_tool(&self) {
        self.0.wait_open().await;
    }
}

/// What a spawn hands the SDK, and the parts the session keeps.
struct SpawnOptions {
    options: claude_agent_sdk_rs::Options,
    /// The profile's Claude config dir.
    config_dir: Option<PathBuf>,
    automatic_mcp: Arc<AtomicBool>,
    /// Set for interactive sessions, which take prompts from a host that can
    /// hold their tools.
    tool_barrier: Option<Arc<RuntimeToolBarrier>>,
}

/// The CLI options of a spawn.
fn spawn_options(
    host: &ClaudeHost,
    config: RuntimeSpawnConfig,
    cli_models: &CliModelResolver,
) -> SpawnOptions {
    let automatic_mcp = Arc::new(AtomicBool::new(
        config.permission_mode == Some(RuntimePermissionMode::Auto),
    ));
    let model = config
        .model
        .as_deref()
        .map(|model| cli_models.resolve(model));
    let system_prompt = config.trimmed_system_prompt().map(str::to_owned);
    let append_system_prompt = if system_prompt.is_none() {
        response_style_instruction(&config)
    } else {
        None
    };
    let naming = matches!(config.purpose, Some(RuntimePurpose::AutoName));
    // Claude Code CLI v2.1.x parses `--effort` but drops it before building
    // the API request (anthropics/claude-code#41028). The CLI does honor
    // `CLAUDE_CODE_EFFORT_LEVEL`, so set both: the env var is what actually
    // reaches the model today, while `--effort` will start working once
    // the upstream bug is fixed.
    let env = match config.thinking_effort.as_ref() {
        Some(effort) => {
            let mut env = config.env.unwrap_or_default();
            env.insert("CLAUDE_CODE_EFFORT_LEVEL".to_string(), effort.clone());
            Some(env)
        }
        None => config.env,
    };
    let env = if naming {
        Some(naming_env(env))
    } else {
        with_todo_tools(env, inherited)
    };
    let env = with_stall_timeout(env, inherited);
    let prompt_suggestions = config.prompt_suggestions && !naming;
    // A naming run has no tool to approve, so plan mode would only add its
    // instructions (and turn the bare `haiku` alias into a Sonnet plan).
    let permission_mode = if naming {
        Some(RuntimePermissionMode::DontAsk)
    } else {
        config.permission_mode
    }
    .map(map_permission_mode);
    let config_dir = (host.config_dir_for_env)(env.as_ref());
    let interactive = config.purpose.is_none();
    let child_session = interactive.then(host.child_session).flatten();
    let tool_barrier = (interactive && config.permission_handler.is_some())
        .then(|| Arc::new(RuntimeToolBarrier::default()));
    let options = claude_agent_sdk_rs::Options::builder()
        .cwd(config.cwd)
        .maybe_permission_mode(permission_mode)
        .maybe_model(model)
        .maybe_effort(config.thinking_effort)
        .maybe_system_prompt(system_prompt)
        .maybe_append_system_prompt(append_system_prompt)
        .maybe_resume(config.resume_session_id)
        .allow_dangerously_skip_permissions(config.allow_bypass_permissions)
        .maybe_can_use_tool(config.permission_handler.map(|handler| {
            ClaudeCanUseToolAdapter::shared(
                handler,
                (host.mcp_approval)(config.mcp_servers.as_ref()),
                automatic_mcp.clone(),
            )
        }))
        .maybe_mcp_servers(config.mcp_servers.map(|servers| {
            servers
                .into_iter()
                .map(|(name, cfg)| (name, map_mcp_server_config(cfg)))
                .collect()
        }))
        .maybe_user_config_file((host.user_file_for_env)(env.as_ref()))
        .maybe_env(env)
        .maybe_tools(naming.then(Vec::new))
        .maybe_disallowed_tools(excluded_tools(EXCLUDED_BUILT_IN_TOOLS, naming))
        .strict_mcp_config(naming)
        .no_session_persistence(naming)
        .prompt_suggestions(prompt_suggestions)
        .maybe_settings(prompt_suggestions.then(suggestion_settings))
        .own_process_group(true)
        .maybe_child_session(child_session)
        .maybe_pre_tool_use(tool_barrier.as_ref().map(|barrier| {
            Arc::new(ClaudeToolBarrier(Arc::clone(barrier)))
                as Arc<dyn claude_agent_sdk_rs::PreToolUse>
        }))
        .build();
    SpawnOptions {
        options,
        config_dir,
        automatic_mcp,
        tool_barrier,
    }
}

/// CadencR's switch works whatever the user chose for the terminal, but an
/// organisation that forbids suggestions keeps the last word: its managed
/// settings outrank these. `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION` is read
/// before any setting, so it would not leave it to them.
fn suggestion_settings() -> Value {
    serde_json::json!({ "promptSuggestionEnabled": true })
}

/// The `--disallowedTools` list of a spawn: none for a naming run, which
/// already offers no built-in tool, nor when nothing is excluded.
fn excluded_tools(excluded: &[&str], naming: bool) -> Option<Vec<String>> {
    let tools = excluded
        .iter()
        .map(|tool| (*tool).to_string())
        .collect::<Vec<_>>();
    (!naming && !tools.is_empty()).then_some(tools)
}

/// A naming run reads one message and answers with a few words, so it skips
/// what only an agent turn needs: the CLAUDE.md files (`--tools ""` and
/// `--strict-mcp-config` already drop the tools and MCP servers) and, where the
/// model allows it, thinking. Settings still load: they can hold the
/// credentials and provider environment the run needs.
fn naming_env(env: Option<HashMap<String, String>>) -> HashMap<String, String> {
    let mut env = env.unwrap_or_default();
    env.insert(
        "CLAUDE_CODE_DISABLE_CLAUDE_MDS".to_string(),
        "1".to_string(),
    );
    env.insert("MAX_THINKING_TOKENS".to_string(), "0".to_string());
    env.insert("CLAUDE_CODE_EFFORT_LEVEL".to_string(), "low".to_string());
    env
}

fn map_mcp_server_config(
    config: RuntimeMcpServerConfig,
) -> claude_agent_sdk_rs::mcp::McpServerConfig {
    match config {
        RuntimeMcpServerConfig::Stdio { command, args, env } => {
            claude_agent_sdk_rs::mcp::McpServerConfig::Stdio { command, args, env }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{excluded_tools, spawn_options};
    use crate::cli_model::CliModelResolver;
    use crate::host::test_host::HOST;
    use crate::Catalogs;
    use cadencr_agent_api::adapter::{RuntimePermissionMode, RuntimePurpose, RuntimeSpawnConfig};
    use cadencr_agent_api::response_style::RICH_MARKDOWN_INSTRUCTION;

    #[tokio::test]
    async fn sdk_hook_waits_on_the_interactive_sessions_own_barrier() {
        use cadencr_agent_api::adapter::{
            RuntimeToolPermissionHandler, RuntimeToolPermissionRequest, RuntimeToolPermissionResult,
        };
        struct NoTools;
        #[async_trait::async_trait]
        impl RuntimeToolPermissionHandler for NoTools {
            async fn can_use_tool(
                &self,
                _: RuntimeToolPermissionRequest,
            ) -> RuntimeToolPermissionResult {
                panic!("the pre-tool hook must not request permission")
            }
        }

        let config = RuntimeSpawnConfig {
            permission_handler: Some(std::sync::Arc::new(NoTools)),
            ..Default::default()
        };
        let spawn = spawn_options(&HOST, config, &CliModelResolver::default());
        let hold = spawn.tool_barrier.unwrap().hold();
        let hook = spawn.options.pre_tool_use.unwrap();
        let mut waiting = hook.before_tool();
        assert!(futures::poll!(&mut waiting).is_pending());
        drop(hold);
        assert!(futures::poll!(&mut waiting).is_ready());
    }

    /// Rows as the CLI's `initialize` reports them (CLI 2.1.322).
    fn cli_models() -> Vec<claude_agent_sdk_rs::ModelInfo> {
        serde_json::from_value(json!([
            {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)"},
            {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5"},
            {"value": "haiku", "resolvedModel": "claude-haiku-5-5", "displayName": "Haiku 5.5"},
        ]))
        .expect("CLI model rows")
    }

    fn arg_after(args: &[String], flag: &str) -> Option<String> {
        let at = args.iter().position(|arg| arg == flag)?;
        args.get(at + 1).cloned()
    }

    /// The CLI plans on Sonnet when its model setting is the bare `haiku`
    /// alias ("haiku plan upgrade"); the concrete id keeps the plan on Haiku.
    #[tokio::test]
    async fn plan_mode_haiku_spawns_with_the_concrete_model_id() {
        let adapter = Catalogs::default();
        adapter
            .load_sdk_models_with(None, |_| async { Ok(cli_models()) })
            .await;
        let cli_models = adapter.cli_model_resolver(None).await;
        let config = RuntimeSpawnConfig {
            permission_mode: Some(RuntimePermissionMode::Plan),
            model: Some("haiku".to_string()),
            ..RuntimeSpawnConfig::default()
        };

        let args = spawn_options(&HOST, config, &cli_models)
            .options
            .to_cli_args();

        assert_eq!(
            arg_after(&args, "--permission-mode").as_deref(),
            Some("plan")
        );
        assert_eq!(
            arg_after(&args, "--model").as_deref(),
            Some("claude-haiku-5-5")
        );
    }

    /// `--model default` runs Haiku 5.5 on CLI 2.1.337, while the CLI reports
    /// (and the picker shows) Opus 5.5 for it: spawn with the reported id.
    #[tokio::test]
    async fn default_model_spawns_with_the_model_the_cli_reports_for_it() {
        let adapter = Catalogs::default();
        adapter
            .load_sdk_models_with(None, |_| async { Ok(cli_models()) })
            .await;
        let cli_models = adapter.cli_model_resolver(None).await;
        let config = RuntimeSpawnConfig {
            model: Some("default".to_string()),
            ..RuntimeSpawnConfig::default()
        };

        let args = spawn_options(&HOST, config, &cli_models)
            .options
            .to_cli_args();

        assert_eq!(
            arg_after(&args, "--model").as_deref(),
            Some("claude-opus-5-5")
        );
    }

    #[test]
    fn normal_session_appends_rich_markdown_without_replacing_system_prompt() {
        let cli_models = CliModelResolver::default();
        for system_prompt in [None, Some("   \n ".to_string())] {
            let config = RuntimeSpawnConfig {
                system_prompt,
                ..RuntimeSpawnConfig::default()
            };
            let options = spawn_options(&HOST, config, &cli_models).options;
            let args = options.to_cli_args();

            assert_eq!(options.system_prompt, None);
            assert_eq!(
                arg_after(&args, "--append-system-prompt").as_deref(),
                Some(RICH_MARKDOWN_INSTRUCTION)
            );
            assert_eq!(arg_after(&args, "--system-prompt"), None);
        }
    }

    /// A naming run offers no tool or MCP server, keeps nothing on disk and
    /// skips plan mode, the CLAUDE.md files and thinking; a session keeps them.
    #[test]
    fn naming_runs_without_tools_memory_or_thinking() {
        const TODO_TOOLS: &str = "CLAUDE_CODE_ENABLE_TODO_TOOLS";
        let cli_models = CliModelResolver::default();
        let naming = RuntimeSpawnConfig {
            purpose: Some(RuntimePurpose::AutoName),
            permission_mode: Some(RuntimePermissionMode::Plan),
            system_prompt: Some("Name this session.".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        let options = spawn_options(&HOST, naming, &cli_models).options;
        let args = options.to_cli_args();

        assert_eq!(arg_after(&args, "--tools").as_deref(), Some(""));
        assert_eq!(
            arg_after(&args, "--permission-mode").as_deref(),
            Some("dontAsk")
        );
        for flag in ["--strict-mcp-config", "--no-session-persistence"] {
            assert!(args.iter().any(|arg| arg == flag), "{flag}");
        }
        assert!(!args.iter().any(|arg| arg == "--disallowedTools"));
        let env = options.env.expect("naming env");
        for (key, value) in [
            ("CLAUDE_CODE_DISABLE_CLAUDE_MDS", "1"),
            ("MAX_THINKING_TOKENS", "0"),
            ("CLAUDE_CODE_EFFORT_LEVEL", "low"),
        ] {
            assert_eq!(env.get(key).map(String::as_str), Some(value), "{key}");
        }
        assert!(!env.contains_key(TODO_TOOLS));

        let session = RuntimeSpawnConfig {
            permission_mode: Some(RuntimePermissionMode::Plan),
            ..RuntimeSpawnConfig::default()
        };
        let options = spawn_options(&HOST, session, &cli_models).options;
        let args = options.to_cli_args();
        assert_eq!(
            arg_after(&args, "--permission-mode").as_deref(),
            Some("plan")
        );
        for flag in ["--tools", "--strict-mcp-config", "--no-session-persistence"] {
            assert!(!args.iter().any(|arg| arg == flag), "{flag}");
        }
        let excluded = args
            .windows(2)
            .filter(|pair| pair[0] == "--disallowedTools")
            .map(|pair| pair[1].as_str())
            .collect::<Vec<_>>();
        assert_eq!(excluded, super::EXCLUDED_BUILT_IN_TOOLS);
        let env = options.env.unwrap_or_default();
        for key in ["CLAUDE_CODE_DISABLE_CLAUDE_MDS", "MAX_THINKING_TOKENS"] {
            assert!(!env.contains_key(key), "{key}");
        }
        assert!(env.contains_key(TODO_TOOLS) || super::inherited(TODO_TOOLS));
    }

    /// Suggestions cost a model call per turn: only a session the user wants
    /// them in asks for them, never a naming run.
    #[test]
    fn only_a_session_that_wants_suggestions_asks_for_them() {
        let cli_models = CliModelResolver::default();
        let spawn = |prompt_suggestions, purpose| {
            let config = RuntimeSpawnConfig {
                prompt_suggestions,
                purpose,
                ..RuntimeSpawnConfig::default()
            };
            let options = spawn_options(&HOST, config, &cli_models).options;
            // It would override an organisation that forbids suggestions.
            let env = options.env.clone().unwrap_or_default();
            assert!(!env.contains_key("CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"));
            let args = options.to_cli_args();
            // The flag would stop a CLI that predates it.
            assert!(!args.iter().any(|arg| arg == "--prompt-suggestions"));
            let settings = args
                .windows(2)
                .find(|pair| pair[0] == "--settings")
                .map(|pair| pair[1].clone());
            (options.prompt_suggestions, settings)
        };

        assert_eq!(spawn(false, None), (false, None));
        assert_eq!(spawn(true, Some(RuntimePurpose::AutoName)), (false, None));
        let settings = r#"{"promptSuggestionEnabled":true}"#.to_string();
        assert_eq!(spawn(true, None), (true, Some(settings)));
    }

    /// Filling `EXCLUDED_BUILT_IN_TOOLS` removes those tools from sessions;
    /// a naming run, offered no built-in tool, needs no exclusion.
    #[test]
    fn excluded_built_in_tools_reach_sessions_only() {
        let excluded = ["ReportFindings", "Workflow"];

        assert_eq!(
            excluded_tools(&excluded, false),
            Some(vec!["ReportFindings".to_string(), "Workflow".to_string()])
        );
        assert_eq!(excluded_tools(&excluded, true), None);
        assert_eq!(excluded_tools(&[], false), None);
    }

    #[test]
    fn auto_name_and_custom_system_prompt_skip_append_system_prompt() {
        let cli_models = CliModelResolver::default();

        let auto_name_without_prompt = RuntimeSpawnConfig {
            purpose: Some(RuntimePurpose::AutoName),
            ..RuntimeSpawnConfig::default()
        };
        let bare_args = spawn_options(&HOST, auto_name_without_prompt, &cli_models)
            .options
            .to_cli_args();
        assert_eq!(arg_after(&bare_args, "--append-system-prompt"), None);
        assert_eq!(arg_after(&bare_args, "--system-prompt"), None);

        let auto_name = RuntimeSpawnConfig {
            purpose: Some(RuntimePurpose::AutoName),
            system_prompt: Some("Name this session.".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        let auto_name_args = spawn_options(&HOST, auto_name, &cli_models)
            .options
            .to_cli_args();
        assert_eq!(arg_after(&auto_name_args, "--append-system-prompt"), None);
        assert_eq!(
            arg_after(&auto_name_args, "--system-prompt").as_deref(),
            Some("Name this session.")
        );

        let custom = RuntimeSpawnConfig {
            system_prompt: Some("  Custom prompt  ".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        let custom_args = spawn_options(&HOST, custom, &cli_models)
            .options
            .to_cli_args();
        assert_eq!(arg_after(&custom_args, "--append-system-prompt"), None);
        assert_eq!(
            arg_after(&custom_args, "--system-prompt").as_deref(),
            Some("Custom prompt")
        );
    }
}
