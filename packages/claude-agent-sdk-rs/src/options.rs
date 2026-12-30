use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use crate::mcp::McpServerConfig;
use crate::permissions::{CanUseTool, PermissionMode};
use crate::query::PreToolUse;

/// Configuration for a Claude query.
#[derive(bon::Builder)]
#[builder(on(String, into))]
pub struct Options {
    /// Working directory for the CLI process.
    #[builder(default = default_cwd(), into)]
    pub cwd: PathBuf,
    /// Permission mode (default, plan, acceptEdits, bypassPermissions, dontAsk).
    pub permission_mode: Option<PermissionMode>,
    /// Override path to the `claude` CLI binary.
    #[builder(into)]
    pub path_to_cli: Option<PathBuf>,
    /// Model name (e.g. "claude-opus-4-5").
    pub model: Option<String>,
    /// Model effort level for effort-capable models.
    pub effort: Option<String>,
    /// System prompt replacing Claude Code's default system prompt.
    pub system_prompt: Option<String>,
    /// System prompt appended to Claude Code's default system prompt.
    pub append_system_prompt: Option<String>,
    /// Session ID to resume an existing conversation.
    pub resume: Option<String>,
    /// Tool names that are auto-approved without prompting.
    pub allowed_tools: Option<Vec<String>>,
    /// Tool names removed from what the CLI offers the model
    /// (`--disallowedTools`).
    pub disallowed_tools: Option<Vec<String>>,
    /// Built-in tools the CLI offers the model (`--tools`); an empty list
    /// offers none. `None` keeps the CLI's default set.
    pub tools: Option<Vec<String>>,
    /// Allow entering `bypassPermissions` later without starting in that
    /// mode. This maps to Claude Code's
    /// `--allow-dangerously-skip-permissions` capability flag.
    #[builder(default)]
    pub allow_dangerously_skip_permissions: bool,
    /// MCP server configurations, keyed by server name.
    pub mcp_servers: Option<HashMap<String, McpServerConfig>>,
    /// Use only `mcp_servers`, ignoring the user, project and plugin MCP
    /// configurations (`--strict-mcp-config`).
    #[builder(default)]
    pub strict_mcp_config: bool,
    /// Keep the conversation off disk, so it can't be resumed
    /// (`--no-session-persistence`).
    #[builder(default)]
    pub no_session_persistence: bool,
    /// Claude Code's user file (`.claude.json`), whose user and per-project
    /// MCP servers are listed as configured before the CLI reports them. The
    /// caller resolves it for the environment the CLI runs with; `None` lists
    /// none from it.
    pub user_config_file: Option<PathBuf>,
    /// Settings sources (default: ["user", "project", "local"]).
    #[builder(default = default_setting_sources())]
    pub setting_sources: Vec<String>,
    /// Always `true` — Cadencr always uses streaming partial messages.
    /// Hardcoded in `to_cli_args` via `--output-format stream-json`.
    #[builder(skip = true)]
    pub include_partial_messages: bool,
    /// Re-emit stdin user messages on stdout so hosts can acknowledge
    /// when a steering prompt has actually reached Claude Code. Enabled by
    /// default; tests may disable it for mock CLIs that exit without draining
    /// every startup/control stdin frame.
    #[builder(default = true)]
    pub replay_user_messages: bool,
    /// Settings for this run alone (`--settings`). They rank above the user's
    /// and the project's files, and below an organisation's managed settings.
    pub settings: Option<serde_json::Value>,
    /// Language / locale override passed to the CLI.
    pub language: Option<String>,

    // --- Runtime-only fields (not serialised to CLI flags) ---
    /// Ask the CLI for a [`PromptSuggestion`](crate::SdkMessage::PromptSuggestion)
    /// after each turn. Sent in `initialize`, whose unknown fields older CLIs
    /// ignore: the equivalent `--prompt-suggestions` flag stops them at launch.
    #[builder(default)]
    pub prompt_suggestions: bool,
    /// Permission handler. When set, every permission control_request from
    /// the CLI is dispatched to this trait method on a *separate* task so
    /// the SDK reader keeps processing other inbound messages (notably the
    /// `control_response`s for `set_permission_mode` issued from inside
    /// the callback itself, e.g. after `ExitPlanMode` approval). `Arc` so
    /// the reader can clone the handle into the spawned task.
    pub can_use_tool: Option<Arc<dyn CanUseTool>>,
    /// Hook awaited before each tool runs (declared to the CLI in
    /// `initialize`); the tool waits for it, then permissions apply as usual.
    pub pre_tool_use: Option<Arc<dyn PreToolUse>>,
    /// Cancellation token for aborting a running query.
    pub abort_signal: Option<CancellationToken>,
    /// Start the CLI as the leader of a new process group (Unix), so signals
    /// sent to the host's own group (a terminal's Ctrl-C) do not reach it,
    /// and the host can signal what the CLI leaves in its group through
    /// [`Query::pid`](crate::Query::pid) once it has exited.
    #[builder(default)]
    pub own_process_group: bool,
    /// A host-owned POSIX session, with cleanup before its leader is reaped.
    pub child_session: Option<cli_discovery::ChildSession>,
    /// Extra environment variables layered on top of the inherited parent env
    /// before spawning the CLI. Use this to switch Claude Code between
    /// Anthropic / Bedrock / Vertex / custom proxies without relaunching the
    /// host process.
    pub env: Option<HashMap<String, String>>,
}

impl Default for Options {
    fn default() -> Self {
        Self::builder().build()
    }
}

fn default_cwd() -> PathBuf {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn default_setting_sources() -> Vec<String> {
    vec!["user".into(), "project".into(), "local".into()]
}

#[allow(clippy::new_without_default)]
impl OptionsBuilder {
    /// Start building [`Options`].
    ///
    /// Prefer [`Options::builder`] in new code.
    #[deprecated(since = "0.9.0", note = "use Options::builder()")]
    pub fn new() -> Self {
        Options::builder()
    }
}

impl Options {
    /// Construct CLI arguments to pass to the `claude` binary.
    ///
    /// Runtime-only fields (`can_use_tool`, `abort_signal`) are never
    /// included here.
    pub fn to_cli_args(&self) -> Vec<String> {
        let mut args = Vec::new();

        // Print mode is required for non-interactive (SDK) usage.
        args.push("--print".to_string());

        // Streaming JSON I/O is always required for the bidirectional protocol.
        args.push("--output-format".to_string());
        args.push("stream-json".to_string());
        args.push("--input-format".to_string());
        args.push("stream-json".to_string());
        // --verbose is required by the CLI when using stream-json output.
        args.push("--verbose".to_string());
        // Include partial streaming events (content_block_delta) for real-time UI.
        args.push("--include-partial-messages".to_string());
        // Re-emit stdin user messages on stdout so hosts can acknowledge
        // when a steering prompt has actually reached Claude Code.
        if self.replay_user_messages {
            args.push("--replay-user-messages".to_string());
        }
        // Force summarized thinking output. Opus 4.7 disables thinking display by
        // default, but Cadencr surfaces thinking summaries in the UI, so we
        // enforce `summarized` regardless of the model's default.
        args.push("--thinking-display".to_string());
        args.push("summarized".to_string());

        // When canUseTool is provided, tell the CLI to delegate permission
        // prompts (including AskUserQuestion) over the stdin/stdout control
        // protocol instead of handling them in the terminal.
        if self.can_use_tool.is_some() {
            args.push("--permission-prompt-tool".to_string());
            args.push("stdio".to_string());
        }

        if let Some(mode) = &self.permission_mode {
            args.push("--permission-mode".to_string());
            args.push(mode.as_cli_flag().to_string());
        }

        if let Some(model) = &self.model {
            args.push("--model".to_string());
            args.push(model.clone());
        }

        if let Some(effort) = &self.effort {
            args.push("--effort".to_string());
            args.push(effort.clone());
        }

        if let Some(session_id) = &self.resume {
            args.push("--resume".to_string());
            args.push(session_id.clone());
        }

        if let Some(prompt) = &self.system_prompt {
            args.push("--system-prompt".to_string());
            args.push(prompt.clone());
        }

        if let Some(prompt) = &self.append_system_prompt {
            args.push("--append-system-prompt".to_string());
            args.push(prompt.clone());
        }

        if let Some(tools) = &self.allowed_tools {
            for tool in tools {
                args.push("--allowedTools".to_string());
                args.push(tool.clone());
            }
        }

        if let Some(tools) = &self.disallowed_tools {
            for tool in tools {
                args.push("--disallowedTools".to_string());
                args.push(tool.clone());
            }
        }

        if let Some(tools) = &self.tools {
            args.push("--tools".to_string());
            args.push(tools.join(","));
        }

        if self.no_session_persistence {
            args.push("--no-session-persistence".to_string());
        }

        if self.allow_dangerously_skip_permissions {
            args.push("--allow-dangerously-skip-permissions".to_string());
        }

        let settings = self.settings.iter();
        args.extend(settings.flat_map(|settings| ["--settings".to_string(), settings.to_string()]));

        if let Some(lang) = &self.language {
            args.push("--language".to_string());
            args.push(lang.clone());
        }

        // MCP servers are serialised as JSON and passed via --mcp-config, by
        // name: the same servers always give the same flag, whatever the
        // map's iteration order.
        if let Some(servers) = &self.mcp_servers {
            if !servers.is_empty() {
                let servers: BTreeMap<_, _> = servers.iter().collect();
                let wrapper = serde_json::json!({ "mcpServers": servers });
                match serde_json::to_string(&wrapper) {
                    Ok(json) => {
                        args.push("--mcp-config".to_string());
                        args.push(json);
                    }
                    Err(e) => {
                        tracing::warn!("Failed to serialize MCP server config: {e}");
                    }
                }
            }
        }
        if self.strict_mcp_config {
            args.push("--strict-mcp-config".to_string());
        }

        args
    }
}

#[cfg(test)]
mod tests {
    use super::{HashMap, McpServerConfig, Options};

    #[test]
    fn to_cli_args_includes_append_system_prompt_without_system_prompt() {
        let args = Options::builder()
            .append_system_prompt("Use rich Markdown")
            .build()
            .to_cli_args();

        assert!(args
            .windows(2)
            .any(|pair| pair == ["--append-system-prompt", "Use rich Markdown"]));
        assert!(!args.iter().any(|arg| arg == "--system-prompt"));
    }

    #[test]
    fn to_cli_args_omits_append_system_prompt_when_unset() {
        let args = Options::default().to_cli_args();
        assert!(!args.iter().any(|arg| arg == "--append-system-prompt"));
    }

    #[test]
    fn default_args_keep_the_cli_tool_mcp_and_session_defaults() {
        let args = Options::default().to_cli_args();
        for flag in [
            "--tools",
            "--disallowedTools",
            "--strict-mcp-config",
            "--no-session-persistence",
        ] {
            assert!(!args.iter().any(|arg| arg == flag), "{flag}");
        }
    }

    #[test]
    fn each_disallowed_tool_gets_its_own_flag() {
        let args = Options::builder()
            .disallowed_tools(vec!["Workflow".to_string(), "ListAgents".to_string()])
            .build()
            .to_cli_args();

        let flags = args
            .windows(2)
            .filter(|pair| pair[0] == "--disallowedTools")
            .map(|pair| pair[1].as_str())
            .collect::<Vec<_>>();
        assert_eq!(flags, ["Workflow", "ListAgents"]);
    }

    #[test]
    fn an_empty_tool_list_offers_no_built_in_tool() {
        let args = Options::builder()
            .tools(Vec::new())
            .strict_mcp_config(true)
            .no_session_persistence(true)
            .build()
            .to_cli_args();

        assert!(args.windows(2).any(|pair| pair == ["--tools", ""]));
        assert!(args.iter().any(|arg| arg == "--strict-mcp-config"));
        assert!(args.iter().any(|arg| arg == "--no-session-persistence"));
        let named = Options::builder()
            .tools(vec!["Read".to_string(), "Grep".to_string()])
            .build()
            .to_cli_args();
        assert!(named
            .windows(2)
            .any(|pair| pair == ["--tools", "Read,Grep"]));
    }

    #[test]
    fn mcp_config_lists_servers_by_name_whatever_the_map_order() {
        let server = |name: &str| {
            (
                name.to_string(),
                McpServerConfig::Stdio {
                    command: format!("/bin/{name}"),
                    args: None,
                    env: None,
                },
            )
        };
        let names = ["cadencr-workspace", "cadencr-browser", "cadencr-project"];
        let flags: std::collections::BTreeSet<String> = (0..names.len())
            .map(|start| {
                let mut servers = HashMap::new();
                for offset in 0..names.len() {
                    let (name, config) = server(names[(start + offset) % names.len()]);
                    servers.insert(name, config);
                }
                let args = Options::builder()
                    .mcp_servers(servers)
                    .build()
                    .to_cli_args();
                let at = args.iter().position(|arg| arg == "--mcp-config").unwrap();
                args[at + 1].clone()
            })
            .collect();

        assert_eq!(flags.len(), 1);
        let flag = flags.into_iter().next().unwrap();
        let browser = flag.find("cadencr-browser").unwrap();
        let project = flag.find("cadencr-project").unwrap();
        let workspace = flag.find("cadencr-workspace").unwrap();
        assert!(browser < project && project < workspace, "{flag}");
    }
}
