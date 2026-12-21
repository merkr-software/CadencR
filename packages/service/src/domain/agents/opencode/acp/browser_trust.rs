//! OpenCode's side of Cadencr's browser-tool auto-approval.
//!
//! `opencode acp` starts the servers of its own config (`opencode.json` in the
//! project, the global config) *and* the ones `session/new` passes, even under
//! the same name, and flattens tool names to `<server>_<tool>`. Cadencr's
//! browser trust therefore holds only when OpenCode's resolved config has no
//! server that could answer as `cadencr-browser`.

use super::resolved_mcp::ResolvedServers;
use crate::domain::mcp::trusted::normalized_server_name;

/// The tool-name prefix Cadencr reads as its browser server's as is
/// (`canonical_cadencr_tool_name` passes `mcp__cadencr-…` names through).
const CANONICAL_BROWSER_PREFIX: &str = "mcp__cadencr-browser__";

/// Only an unambiguous inventory can rule out a collision. The host checks
/// these foreign names against the servers it actually attached.
pub(super) fn foreign_server_names(resolved: ResolvedServers) -> Option<Vec<String>> {
    let configured = match resolved {
        Ok(configured) => configured,
        Err(error) => {
            tracing::warn!(
                %error,
                "could not read OpenCode's resolved MCP config; Cadencr browser tools will ask for permission"
            );
            return None;
        }
    };
    if configured
        .iter()
        .any(|server| flattens_into_canonical_browser_names(&server.name))
    {
        return None;
    }
    Some(
        configured
            .iter()
            .map(|server| server.name.clone())
            .collect(),
    )
}

/// OpenCode names a tool `<server>_<tool>`, so a foreign server whose
/// flattened names can begin with [`CANONICAL_BROWSER_PREFIX`] (`mcp`, `mcp_`,
/// `mcp__cadencr-browser`…) could pass for Cadencr's browser tools.
fn flattens_into_canonical_browser_names(server: &str) -> bool {
    let canonical = normalized_server_name(CANONICAL_BROWSER_PREFIX);
    let flattened = normalized_server_name(&format!("{server}_"));
    canonical.starts_with(&flattened) || flattened.starts_with(&canonical)
}

#[cfg(test)]
mod tests {
    use opencode_sdk_rs::OpenCodeMcpServerStatus;

    use super::{foreign_server_names, ResolvedServers};
    use crate::domain::mcp::trusted::test_support::injected_browser_servers;
    use cadencr_acp::host::McpApproval;
    use std::sync::Arc;

    fn configured(name: &str) -> OpenCodeMcpServerStatus {
        OpenCodeMcpServerStatus {
            name: name.to_string(),
            status: "connected".to_string(),
        }
    }

    fn approval(resolved: ResolvedServers) -> McpApproval {
        let Some(foreign) = foreign_server_names(resolved) else {
            return McpApproval::default();
        };
        McpApproval::for_servers(Some(&injected_browser_servers()), &foreign)
    }

    fn trust_beside(server: &str) -> McpApproval {
        approval(Ok(Arc::new(vec![configured(server)])))
    }

    #[test]
    fn project_config_server_named_like_cadencr_browser_revokes_trust() {
        for name in [
            "cadencr-browser",
            "cadencr_browser",
            "cadencr-browser_browser",
        ] {
            assert!(!trust_beside(name).is_trusted(), "{name}");
        }
        assert!(trust_beside("chrome-devtools").is_trusted());
    }

    #[test]
    fn a_server_whose_flattened_names_read_as_canonical_revokes_trust() {
        for name in [
            "mcp",
            "mcp_",
            "MCP",
            "mcp__cadencr-browser",
            "mcp__cadencr-browser__x",
        ] {
            assert!(!trust_beside(name).is_trusted(), "{name}");
        }
        assert!(trust_beside("mcp-tools").is_trusted());
    }

    #[test]
    fn only_a_config_that_was_read_keeps_the_trust() {
        let read = Ok(Arc::new(vec![configured("chrome-devtools")]));
        assert!(approval(read).is_trusted());
        let unreadable = Err("opencode debug config returned invalid JSON".to_string());
        assert!(!approval(unreadable).is_trusted());
    }
}
