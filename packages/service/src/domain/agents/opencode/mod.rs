//! Host integrations for OpenCode. The façade supplies the adapter's codecs
//! independently of settings initialization and registry lookups.

pub(crate) mod auth_status;
mod browser_trust;
pub mod storage;
pub mod updates;

use crate::domain::imports::types::ImportedMessage;
use futures::future::BoxFuture;
use std::path::PathBuf;

pub use super::process_sessions::for_runtime as child_session;
pub use browser_trust::foreign_servers;

pub const PROVIDER_ID: &str = "opencode";

pub struct OpenCodeBindings {
    pub discovery: fn() -> cli_discovery::DiscoverySpec,
    pub set_binary_override: fn(Option<PathBuf>),
    pub update_package: fn() -> BoxFuture<'static, &'static str>,
    pub mode_id_for_agent: fn(&str) -> String,
    pub agent_name_from_mode_id: fn(&str) -> Option<&str>,
    pub session_model: fn(Option<String>) -> Option<String>,
    pub append_message: fn(&serde_json::Value, &mut Vec<ImportedMessage>),
    pub canonical_tool_name: fn(String) -> String,
}

#[linkme::distributed_slice]
pub static OPENCODE_BINDINGS: [OpenCodeBindings];

pub(crate) fn bindings() -> &'static OpenCodeBindings {
    let [bindings] = &*OPENCODE_BINDINGS else {
        panic!("the service must link exactly one OpenCode adapter");
    };
    bindings
}

#[cfg(test)]
mod adapter;
#[cfg(test)]
pub use adapter::{model_refs, OpenCodeAdapter};
