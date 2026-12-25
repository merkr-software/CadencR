//! OpenCode's side of Cadencr's browser-tool auto-approval.
//!
//! `opencode acp` starts the servers of its own config (`opencode.json` in the
//! project, the global config) *and* the ones `session/new` passes, even under
//! the same name, and flattens tool names to `<server>_<tool>`. Cadencr's
//! browser trust therefore holds only when OpenCode's resolved config has no
//! server that could answer as `cadencr-browser`.

use crate::domain::agents::builtin_mcp::trusted::normalized_server_name;

/// The tool-name prefix Cadencr reads as its browser server's as is
/// (`canonical_cadencr_tool_name` passes `mcp__cadencr-…` names through).
const CANONICAL_BROWSER_PREFIX: &str = "mcp__cadencr-browser__";

/// Only an unambiguous inventory can rule out a collision. The host checks
/// these foreign names against the servers it actually attached.
pub fn foreign_servers(configured: Vec<String>) -> Option<Vec<String>> {
    (!configured
        .iter()
        .any(|name| flattens_into_canonical_browser_names(name)))
    .then_some(configured)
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
    use super::foreign_servers;
    use crate::domain::agents::builtin_mcp::trusted::test_support::injected_browser_servers;
    use cadencr_acp::host::McpApproval;

    fn trust_beside(server: &str) -> McpApproval {
        let Some(foreign) = foreign_servers(vec![server.to_owned()]) else {
            return McpApproval::default();
        };
        McpApproval::for_servers(Some(&injected_browser_servers()), &foreign)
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
}
