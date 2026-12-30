//! Cadencr connector for the native Antigravity CLI.

mod access;
mod catalog;
mod cli;
mod config;
mod conversations;
mod events;
mod guardrails;
mod mcp_inventory;
mod native_compat;
mod provider;
mod quota;
mod relay;
mod slash_commands;
mod updates;
mod worktree;

fn main() -> std::process::ExitCode {
    cadencr_provider_sdk::run_cli(&provider::AntigravityProvider)
}
