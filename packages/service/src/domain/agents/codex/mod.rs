//! Host integrations for the standalone Codex runtime.

pub(crate) mod auth_status;
pub mod extensions;
pub(crate) mod relocation;
pub mod updates;

pub use super::codex_profiles::{self as profiles, routes};
pub use super::process_sessions::new as child_session;

/// Persisted provider id used by imports and host-owned profiles.
pub const PROVIDER_ID: &str = "codex_cli";

#[cfg(test)]
mod adapter;
#[cfg(test)]
pub(crate) use adapter::adapter;

#[cfg(test)]
pub(crate) mod runtime_error {
    pub(crate) use cadencr_codex::app_server_exited;
}

#[cfg(test)]
mod tests {
    use super::adapter::{adapter, HOST};
    use crate::domain::agents::adapter::{AgentRuntimeAdapter, RuntimeUserShellStrategy};
    use crate::domain::agents::builtin_mcp::trusted::test_support::injected_servers;

    #[test]
    fn only_attached_unshadowed_servers_get_host_approval() {
        let servers = injected_servers(&["browser", "project"]);
        let allowed = (HOST.mcp_approval)(Some(&servers), &mut std::iter::empty());
        assert!(allowed("cadencr-browser", "browser_open_url", false));
        assert!(!allowed("cadencr-browser", "browser_evaluate", true));
        assert!(!allowed("cadencr-project", "project_list_sessions", false));
        assert!(allowed("cadencr-project", "project_list_sessions", true));
        assert!(!allowed("cadencr-project", "project_respond_gate", true));
        assert!(!allowed(
            "cadencr-workspace",
            "workspace_list_projects",
            true
        ));
        let shadowed = (HOST.mcp_approval)(Some(&servers), &mut ["cadencr_browser"].into_iter());
        assert!(!shadowed("cadencr-browser", "browser_open_url", true));
        assert!(shadowed("cadencr-project", "project_list_sessions", true));
        let detached = (HOST.mcp_approval)(None, &mut std::iter::empty());
        assert!(!detached("cadencr-browser", "browser_open_url", true));
    }

    #[test]
    fn project_calls_outlive_interactive_asks_without_enabling_elicitation() {
        let project = (HOST.mcp_server_options)("cadencr-project");
        assert!(project.tool_timeout.unwrap() > crate::domain::agents::builtin_mcp::UI_ASK_TIMEOUT);
        assert!(!project.approval_elicitation);
        for name in ["cadencr-browser", "cadencr-workspace", "custom"] {
            let options = (HOST.mcp_server_options)(name);
            assert!(!options.approval_elicitation);
            assert_eq!(options.tool_timeout, None);
        }
    }

    #[test]
    fn advertises_prompt_receipts_for_steering_messages() {
        let adapter = adapter();
        assert!(adapter.provider_capabilities().receipts.supported());
    }

    #[test]
    fn delegates_user_shell_to_codex() {
        assert_eq!(
            adapter().user_shell_strategy(),
            RuntimeUserShellStrategy::ProviderNative
        );
    }

    #[test]
    fn preserves_explicit_bare_model_id() {
        let adapter = adapter();
        let catalog = adapter.catalog_entry();

        assert_eq!(
            adapter.canonicalize_model_id("gpt-5.6-sol", &catalog.models),
            "gpt-5.6-sol"
        );
    }

    #[test]
    fn advertises_session_branching_capability() {
        let adapter = adapter();
        assert!(adapter.session_branching().is_some());
    }
    #[test]
    fn adapter_owns_legacy_access_mode_mirroring() {
        assert_eq!(
            adapter().legacy_access_mode_wire(Some("fullAccess")),
            Some("fullAccess".into())
        );
        assert_eq!(adapter().legacy_access_mode_wire(None), None);
    }
}
