//! Provider-neutral MCP schemas and the wire arguments of project commands.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

mod project_archive_schema;
mod project_merge_schema;
mod project_node_schema;
mod project_schema;
mod project_ui_schema;
mod send_message_schema;
mod spawn;

pub use project_schema::schema;
pub use send_message_schema::schema as send_message_schema;
pub use spawn::{local_branch_mode, spawn_arguments};

/// Borrowed from the process registry, including providers installed at startup.
pub struct Provider {
    pub provider_id: &'static str,
    pub model_guidance: Option<&'static str>,
}

pub type ProviderCatalog = fn() -> Vec<Provider>;
