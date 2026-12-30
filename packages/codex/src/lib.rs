//! Codex runtime behavior and translation between the agent API and the app-server SDK.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

mod app_server_failure;
mod async_questions;
mod branching;
mod command_decisions;
mod commands;
mod config_fingerprint;
mod event_command_actions;
mod event_command_execution;
mod event_inputs;
mod event_items;
mod event_json;
mod event_lifecycle;
mod event_loop;
mod event_mcp_items;
mod event_payloads;
#[cfg(test)]
mod event_payloads_tests;
mod event_plan;
mod event_plan_item;
mod event_raw;
#[cfg(test)]
mod event_raw_tests;
mod event_reasoning;
mod event_reasoning_state;
mod event_state;
mod event_subagent_activity;
mod event_subagent_recovery;
mod event_subagent_reports;
mod event_subagent_routes;
mod event_subagents;
mod event_system;
mod event_tool_item;
mod event_turn_state;
mod event_usage;
mod event_web;
mod events;
mod goal;
mod host;
mod input;
mod instructions;
mod launch;
mod legacy_permissions;
mod live_catalog;
mod mcp;
mod mcp_status;
mod model;
mod naming;
mod native_config;
mod permission_details;
mod permission_options;
#[cfg(test)]
mod permission_options_tests;
mod permissions;
mod profile_runtime;
mod prompt_attachments;
mod prompt_receipts;
mod prompt_suggestion;
mod quota;
mod raw_tool_names;
mod responses;
mod revision_cache;
mod runtime_error;
mod runtime_start;
mod server_request_method;
mod session;
mod session_permissions;
mod spawn_options;
mod thread_params;
mod timeouts;
mod todo_tool;
mod trusted_mcp;
mod turn_commands;
mod turn_start;
mod turn_steer_recovery;
mod worktree_config;

use std::borrow::Cow;
use std::collections::HashSet;

use async_trait::async_trait;
use codex_app_server_sdk_rs::CodexModel;
use serde_json::Value;

use self::live_catalog::live_catalog;
use self::runtime_start::ThreadStart;
use cadencr_agent_api::adapter::catalog::{
    ModelCatalogEntry, ProviderCatalogEntry, ProviderModeCatalogEntry, ProviderStatus,
};
use cadencr_agent_api::adapter::{
    self, catalog, static_config_paths, AgentRuntimeAdapter, AgentRuntimeSession,
    LocalProfileSource, ResolvedRuntimeProfile, RuntimeAccessMode, RuntimeCompactionStrategy,
    RuntimeConfigOverrides, RuntimeEffectiveConfig, RuntimeError, RuntimePermissionRequest,
    RuntimePromptCommandPlacement, RuntimePromptCommandPolicy, RuntimeSkillReferenceTrigger,
    RuntimeSlashCommand, RuntimeSpawnConfig, RuntimeUserShellStrategy,
};
pub use codex_app_server_sdk_rs::{codex_discovery_spec, set_binary_override};
pub use host::{CodexHost, McpApproval, McpServerOptions};
pub use runtime_error::app_server_exited;

pub struct CodexAdapter {
    profiles: &'static dyn LocalProfileSource,
    host: &'static CodexHost,
}

impl CodexAdapter {
    pub fn new(profiles: &'static dyn LocalProfileSource, host: &'static CodexHost) -> Self {
        Self { profiles, host }
    }
}

pub const PROVIDER_ID: &str = "codex_cli";
const PROVIDER_LABEL: &str = "Codex CLI";
const DEFAULT_MODE_REQUEST_USER_INPUT_FEATURE: &str = "default_mode_request_user_input";
const FAST_SERVICE_TIER: &str = "priority";

fn fast_service_tier_value(enabled: bool) -> Value {
    if enabled {
        Value::String(FAST_SERVICE_TIER.to_string())
    } else {
        Value::Null
    }
}

fn catalog_from_models(models: Vec<CodexModel>) -> ProviderCatalogEntry {
    let default_model = models
        .iter()
        .find(|model| model.is_default)
        .or_else(|| models.first())
        .map(|model| model.id.clone());
    ProviderCatalogEntry {
        id: PROVIDER_ID.to_string(),
        label: PROVIDER_LABEL.to_string(),
        icon_data: None,
        status: ProviderStatus::Available,
        status_message: None,
        refresh_error: None,
        models: models.into_iter().map(model_entry).collect(),
        modes: Vec::new(),
        access_modes: access_mode_catalog(),
        default_model,
    }
}

fn access_mode_catalog() -> Vec<ProviderModeCatalogEntry> {
    vec![
        ProviderModeCatalogEntry {
            id: "default".to_string(),
            label: "Default".to_string(),
            accent: None,
            description: Some(
                "Runs in the workspace-write sandbox. Codex asks you to review command, network, or file access when approval is needed."
                    .to_string(),
            ),
        },
        ProviderModeCatalogEntry {
            id: "fullAccess".to_string(),
            label: "Full Access".to_string(),
            accent: None,
            description: Some(
                "Disables sandboxing and approval prompts. Codex can run commands and access files or network without asking first."
                    .to_string(),
            ),
        },
        ProviderModeCatalogEntry {
            id: "autoReview".to_string(),
            label: "Auto Review".to_string(),
            accent: None,
            description: Some(
                "Keeps the workspace-write sandbox, but lets Codex automatically review approval requests instead of routing each one to you."
                    .to_string(),
            ),
        },
    ]
}

fn unavailable_catalog(message: impl Into<String>) -> ProviderCatalogEntry {
    ProviderCatalogEntry::unavailable(PROVIDER_ID, PROVIDER_LABEL, message)
}

fn model_entry(model: CodexModel) -> ModelCatalogEntry {
    let mut seen = HashSet::new();
    let default_effort_level = model
        .default_effort
        .map(|effort| effort.trim().to_string())
        .filter(|effort| !effort.is_empty());
    let supported_efforts = model
        .supported_efforts
        .into_iter()
        .filter_map(|effort| {
            let effort = effort.trim().to_string();
            (!effort.is_empty() && seen.insert(effort.clone())).then_some(effort)
        })
        .collect::<Vec<_>>();
    let supports_fast_mode = model
        .service_tiers
        .iter()
        .any(|tier| tier.id == FAST_SERVICE_TIER);
    ModelCatalogEntry {
        id: model.id,
        label: model.label,
        description: model.description,
        supports_effort: Some(!supported_efforts.is_empty()),
        supported_effort_levels: (!supported_efforts.is_empty()).then_some(supported_efforts),
        default_effort_level,
        supports_adaptive_thinking: None,
        supports_fast_mode: Some(supports_fast_mode),
        supports_auto_mode: None,
    }
}

include!("adapter_impl.rs");

#[cfg(test)]
mod tests {
    use super::{catalog_from_models, model_entry};
    use codex_app_server_sdk_rs::{CodexModel, CodexServiceTier};
    use serde_json::Value;

    #[test]
    fn catalog_projection_matches_phase_zero_parity_fixture() {
        let catalog = catalog_from_models(vec![
            CodexModel {
                id: "gpt-parity-default".to_string(),
                label: "GPT Parity Default".to_string(),
                description: Some("Default parity model".to_string()),
                supported_efforts: vec![
                    "low".to_string(),
                    "high".to_string(),
                    "high".to_string(),
                    String::new(),
                ],
                default_effort: Some("high".to_string()),
                service_tiers: vec![CodexServiceTier {
                    id: "standard".to_string(),
                    name: "Standard".to_string(),
                    description: None,
                }],
                context_window: Some(200_000),
                is_default: true,
            },
            CodexModel {
                id: "gpt-parity-fast".to_string(),
                label: "GPT Parity Fast".to_string(),
                description: Some("Fast parity model".to_string()),
                supported_efforts: vec!["medium".to_string(), "xhigh".to_string()],
                default_effort: Some("medium".to_string()),
                service_tiers: vec![CodexServiceTier {
                    id: "priority".to_string(),
                    name: "Fast".to_string(),
                    description: Some("Faster service tier".to_string()),
                }],
                context_window: Some(1_000_000),
                is_default: false,
            },
        ]);
        let actual = serde_json::to_value(catalog).expect("Codex catalog should serialize");
        let expected: Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/provider_parity/v1/codex_catalog.json"
        )))
        .expect("Codex parity fixture should be valid JSON");

        assert_eq!(actual, expected);
    }

    #[test]
    fn preserves_reasoning_efforts_advertised_by_codex() {
        let entry = model_entry(CodexModel {
            id: "gpt-5.6-sol".to_string(),
            label: "GPT-5.6-Sol".to_string(),
            description: None,
            supported_efforts: vec![
                "low".to_string(),
                "max".to_string(),
                "ultra".to_string(),
                "future".to_string(),
                " ultra ".to_string(),
                String::new(),
            ],
            default_effort: Some("low".to_string()),
            service_tiers: vec![codex_app_server_sdk_rs::CodexServiceTier {
                id: "priority".to_string(),
                name: "Fast".to_string(),
                description: Some("1.5x speed, increased usage".to_string()),
            }],
            context_window: None,
            is_default: true,
        });

        assert_eq!(
            entry.supported_effort_levels,
            Some(vec![
                "low".to_string(),
                "max".to_string(),
                "ultra".to_string(),
                "future".to_string(),
            ])
        );
        assert_eq!(entry.default_effort_level.as_deref(), Some("low"));
        assert_eq!(entry.supports_fast_mode, Some(true));
    }

    #[test]
    fn fast_capability_requires_the_priority_tier_id() {
        let entry = model_entry(CodexModel {
            id: "gpt-future".to_string(),
            label: "GPT Future".to_string(),
            description: None,
            supported_efforts: vec![],
            default_effort: None,
            service_tiers: vec![codex_app_server_sdk_rs::CodexServiceTier {
                id: "standard".to_string(),
                name: "Fast".to_string(),
                description: None,
            }],
            context_window: None,
            is_default: false,
        });

        assert_eq!(entry.supports_fast_mode, Some(false));
    }
}
