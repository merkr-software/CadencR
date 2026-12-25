use std::borrow::Cow;

use super::adapter::{RuntimeCapabilities, RuntimePermissionMode};
use super::runtime_adapter;

/// Strictly parse a permission mode wire string, returning `None` for unknown
/// values instead of defaulting to `Default`.
pub(crate) fn parse_permission_mode_wire(mode: &str) -> Option<RuntimePermissionMode> {
    match mode {
        "default" => Some(RuntimePermissionMode::Default),
        "acceptEdits" => Some(RuntimePermissionMode::AcceptEdits),
        "bypassPermissions" => Some(RuntimePermissionMode::BypassPermissions),
        "plan" => Some(RuntimePermissionMode::Plan),
        "ask" => Some(RuntimePermissionMode::Ask),
        "auto" => Some(RuntimePermissionMode::Auto),
        "dontAsk" => Some(RuntimePermissionMode::DontAsk),
        _ => (super::opencode::bindings().agent_name_from_mode_id)(mode)
            .map(|name| RuntimePermissionMode::OpenCodeAgent(name.to_owned())),
    }
}

/// Parse a permission mode string from the client into a PermissionMode enum value.
pub(crate) fn parse_permission_mode(mode: &str) -> RuntimePermissionMode {
    parse_permission_mode_wire(mode).unwrap_or(RuntimePermissionMode::Default)
}

pub(crate) fn permission_mode_wire(mode: &RuntimePermissionMode) -> String {
    match mode {
        RuntimePermissionMode::Default => "default".to_string(),
        RuntimePermissionMode::AcceptEdits => "acceptEdits".to_string(),
        RuntimePermissionMode::BypassPermissions => "bypassPermissions".to_string(),
        RuntimePermissionMode::Plan => "plan".to_string(),
        RuntimePermissionMode::Ask => "ask".to_string(),
        RuntimePermissionMode::Auto => "auto".to_string(),
        RuntimePermissionMode::DontAsk => "dontAsk".to_string(),
        RuntimePermissionMode::OpenCodeAgent(name) => {
            (super::opencode::bindings().mode_id_for_agent)(name)
        }
    }
}

/// Interpret a stored or requested wire value against the controls discovered
/// for this workspace. The adapter only evaluates normalized modes.
pub(crate) fn resolve_permission_mode(
    capabilities: &RuntimeCapabilities,
    requested: Option<&str>,
) -> Option<RuntimePermissionMode> {
    let mode = parse_permission_mode(requested.unwrap_or(&capabilities.default_mode));
    capabilities.supports_permission_mode(&mode).then_some(mode)
}

pub(crate) fn initial_permission_mode(
    capabilities: &RuntimeCapabilities,
    requested: Option<&str>,
) -> Option<RuntimePermissionMode> {
    requested
        .and_then(|wire| resolve_permission_mode(capabilities, Some(wire)))
        .or_else(|| resolve_permission_mode(capabilities, None))
}

/// How a permission answer reaches this provider's runtime. Unknown providers
/// use the session's `respond_permission`, the trait default.
pub(crate) fn provider_permission_response_route(
    provider: &str,
) -> crate::domain::agents::adapter::RuntimePermissionResponseRoute {
    runtime_adapter(provider)
        .map(|adapter| adapter.permission_response_route())
        .unwrap_or(crate::domain::agents::adapter::RuntimePermissionResponseRoute::Session)
}

/// Wire string the chip should land on after a session switches to this
/// provider. Mirrors `defaultEditModeFor` in `lib/provider-modes.ts`.
pub(crate) fn default_permission_mode_wire(provider: &str) -> Cow<'static, str> {
    runtime_adapter(provider)
        .map(|adapter| adapter.provider_capabilities().default_mode)
        .unwrap_or(Cow::Borrowed("acceptEdits"))
}

/// Parsed counterpart of [`default_permission_mode_wire`]. Use this from
/// runtime-spawn paths that need a `RuntimePermissionMode`; the wire variant
/// stays for DB persistence and `mode.changed` broadcasts.
pub(crate) fn default_permission_mode(provider: &str) -> RuntimePermissionMode {
    parse_permission_mode(&default_permission_mode_wire(provider))
}

/// Wire string the chip should land on after a plan is approved
/// (post-`ExitPlanMode`). Dispatches to the adapter so the per-provider
/// matrix lives next to the rest of each adapter's mode policy. Mirrored on
/// the frontend by `postPlanApprovalModeFor` in `lib/provider-modes.ts`.
pub(crate) fn post_plan_approval_mode_wire(
    provider: &str,
    model: Option<&str>,
    default: Cow<'static, str>,
) -> Cow<'static, str> {
    match runtime_adapter(provider) {
        Some(adapter) => adapter.post_plan_approval_mode_wire(model, default),
        None => default,
    }
}

/// If the post-plan target mode was rejected by the CLI, return the
/// fallback wire string the orchestrator should retry with. `None` means
/// surface the original rejection.
pub(crate) fn post_plan_approval_fallback_mode_wire(
    provider: &str,
    failed_mode_wire: &str,
) -> Option<Cow<'static, str>> {
    runtime_adapter(provider)
        .and_then(|adapter| adapter.post_plan_approval_fallback_mode_wire(failed_mode_wire))
}

#[cfg(test)]
mod tests {
    use super::{
        initial_permission_mode, parse_permission_mode, permission_mode_wire,
        resolve_permission_mode,
    };
    use crate::domain::agents::adapter::RuntimePermissionMode;

    #[test]
    fn a_saved_skill_configuration_accepts_the_shared_modes() {
        use crate::domain::settings_store::registry::virtual_skill_config::PERMISSION_MODES;
        let shared = [
            RuntimePermissionMode::Default,
            RuntimePermissionMode::AcceptEdits,
            RuntimePermissionMode::BypassPermissions,
            RuntimePermissionMode::Plan,
            RuntimePermissionMode::Ask,
            RuntimePermissionMode::Auto,
            RuntimePermissionMode::DontAsk,
        ]
        .map(|mode| permission_mode_wire(&mode));
        assert_eq!(shared, PERMISSION_MODES);
    }

    #[test]
    fn parses_opencode_agent_mode() {
        let mode = parse_permission_mode("opencodeAgent:documentor");
        assert_eq!(
            mode,
            RuntimePermissionMode::OpenCodeAgent("documentor".to_string())
        );
        assert_eq!(permission_mode_wire(&mode), "opencodeAgent:documentor");
    }

    #[test]
    fn parses_and_serializes_ask_mode() {
        let mode = parse_permission_mode("ask");
        assert_eq!(mode, RuntimePermissionMode::Ask);
        assert_eq!(permission_mode_wire(&mode), "ask");
        assert_eq!(
            super::parse_permission_mode_wire("ask"),
            Some(RuntimePermissionMode::Ask)
        );
        assert_eq!(super::parse_permission_mode_wire("unknown"), None);
    }

    #[test]
    fn effective_mode_filters_values_the_adapter_does_not_support() {
        let caps = crate::domain::agents::runtime_adapter("codex_cli")
            .unwrap()
            .provider_capabilities();
        assert_eq!(
            resolve_permission_mode(&caps, Some("plan")),
            Some(RuntimePermissionMode::Plan)
        );
        assert_eq!(
            resolve_permission_mode(&caps, Some("ask")),
            Some(RuntimePermissionMode::Ask)
        );
        assert_eq!(resolve_permission_mode(&caps, Some("auto")), None);
    }

    #[test]
    fn an_unsupported_request_falls_back_to_the_provider_default() {
        let caps = crate::domain::agents::runtime_adapter("codex_cli")
            .unwrap()
            .provider_capabilities();
        assert_eq!(
            initial_permission_mode(&caps, Some("auto")),
            Some(RuntimePermissionMode::Default)
        );
        assert_eq!(
            initial_permission_mode(&caps, Some("plan")),
            Some(RuntimePermissionMode::Plan)
        );
        assert_eq!(
            initial_permission_mode(&caps, None),
            Some(RuntimePermissionMode::Default)
        );
    }
}
