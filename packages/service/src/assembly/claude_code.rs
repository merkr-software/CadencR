//! Compiled with the provider table, never by the agents crate itself.

use std::sync::Arc;

use cadencr_agents::builtin_mcp::trusted::CadencrMcpTrust;
use cadencr_agents::claude_code::{
    child_session, config_dir_for_env, config_dir_for_profile, profile_env, profiles,
    transcripts_dir, user_file_for_env, ClaudeProfiles, CliProcesses,
};
use cadencr_agents::imports::ClaudeCodeHistory;
use cadencr_base::settings_store;
use cadencr_base::shared::atomic_file;
pub use cadencr_claude_code::ClaudeCodeAdapter;
use cadencr_claude_code::ClaudeHost;

pub(crate) static HOST: ClaudeHost = ClaudeHost {
    profiles: &ClaudeProfiles,
    conversation_history: Some(&ClaudeCodeHistory),
    default_profile: profiles::DEFAULT_PROFILE_NAME,
    profile_env,
    config_dir: |profile| config_dir_for_profile(profile).map_err(|error| error.to_string()),
    transcripts_dir,
    config_dir_for_env,
    user_file_for_env,
    cache_dir: || settings_store::dir::cache_sibling_dir("cache"),
    write_atomic: |path, content| {
        atomic_file::write_atomic(path, content).map_err(|e| e.to_string())
    },
    child_session,
    watch_processes: |pid, exited| {
        let processes = CliProcesses::watch(pid, exited);
        Arc::new(move || processes.note_commands())
    },
    mcp_approval: |servers| {
        let trust = CadencrMcpTrust::injected_in(servers);
        Arc::new(move |name, automatic| trust.allows_in_mode(name, automatic))
    },
};

/// Every lookup, including pre-settings library access, borrows this instance.
pub static CLAUDE_CODE_ADAPTER: ClaudeCodeAdapter = ClaudeCodeAdapter::new(&HOST);
