use crate::{AcpClientInfo, AcpProcessTreePolicy};
use tokio::process::Command;

/// Options for `AcpClient::spawn`.
#[derive(bon::Builder)]
pub struct AcpSpawnOptions {
    pub command: Command,
    pub client_info: AcpClientInfo,
    /// Maximum size of one stderr line. ACP stdout is parsed by the official SDK.
    pub max_line_bytes: Option<usize>,
    /// Whether provider stderr may be written to Cadencr logs.
    #[builder(default)]
    pub stderr_policy: AcpStderrPolicy,
    /// Opt-in process-tree ownership. Built-ins preserve their current behavior.
    #[builder(default)]
    pub process_tree_policy: AcpProcessTreePolicy,
    pub child_session: Option<cli_discovery::ChildSession>,
    #[builder(default)]
    pub exclude_launcher_ports: bool,
    pub spawn_guard: Option<Box<dyn Send + 'static>>,
    /// Rewrites the wire between the agent's pipes and this client.
    pub wire_transform: Option<std::sync::Arc<dyn crate::wire_transform::AcpWireTransform>>,
}

/// Provider-neutral handling of ACP subprocess diagnostics. Every policy but
/// `Discard` keeps the last lines (credentials masked) for the error that
/// reports the agent's death.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub enum AcpStderrPolicy {
    /// Preserve the established built-in behavior: log every line.
    #[default]
    Log,
    /// Drain and bound stderr without surfacing its contents.
    Discard,
    /// A third-party agent: log a bounded number of lines per process,
    /// tagged with `provider`, with `secrets` (its profile's values) masked.
    Redacted {
        provider: String,
        secrets: Vec<String>,
    },
}
