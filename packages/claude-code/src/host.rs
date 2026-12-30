//! Host-owned services supplied once by the service assembly.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use cadencr_agent_api::adapter::{
    ConversationHistorySource, LocalProfileSource, RuntimeError, RuntimeMcpServerConfig,
};
use cli_discovery::ChildSession;

type Env = HashMap<String, String>;
type ProcessExit = Pin<Box<dyn Future<Output = ()> + Send>>;
pub(crate) type NoteCommands = Arc<dyn Fn() + Send + Sync>;
pub type McpApproval = Arc<dyn Fn(&str, bool) -> bool + Send + Sync>;
type ApprovalFactory = fn(Option<&HashMap<String, RuntimeMcpServerConfig>>) -> McpApproval;

pub struct ClaudeHost {
    pub profiles: &'static dyn LocalProfileSource,
    /// The transcripts Claude Code saves, for the host to import.
    pub conversation_history: Option<&'static dyn ConversationHistorySource>,
    pub default_profile: &'static str,
    pub profile_env: fn(Option<&str>) -> Result<Option<Env>, RuntimeError>,
    pub config_dir: fn(Option<&str>) -> Result<PathBuf, String>,
    pub transcripts_dir: fn(&Path, &Path) -> PathBuf,
    pub config_dir_for_env: fn(Option<&Env>) -> Option<PathBuf>,
    pub user_file_for_env: fn(Option<&Env>) -> Option<PathBuf>,
    pub cache_dir: fn() -> PathBuf,
    pub write_atomic: fn(&Path, &str) -> Result<(), String>,
    pub child_session: fn() -> Option<ChildSession>,
    /// Fallback for launches without a host-owned child session.
    pub watch_processes: fn(u32, ProcessExit) -> NoteCommands,
    pub mcp_approval: ApprovalFactory,
}

#[cfg(test)]
pub(super) mod test_host {
    use super::*;
    use cadencr_agent_api::adapter::{catalog::ProviderProfilesResponse, ResolvedRuntimeProfile};

    struct Profiles;
    impl LocalProfileSource for Profiles {
        fn active_id(&self) -> Result<Option<String>, RuntimeError> {
            unreachable!("profile reads are exercised by the host tests")
        }
        fn catalog(&self) -> Result<ProviderProfilesResponse, RuntimeError> {
            unreachable!("profile reads are exercised by the host tests")
        }
        fn resolve(&self, _: Option<&str>) -> Result<ResolvedRuntimeProfile, RuntimeError> {
            unreachable!("profile reads are exercised by the host tests")
        }
    }

    thread_local! {
        static CACHE: tempfile::TempDir = tempfile::tempdir().unwrap();
    }

    pub(crate) static HOST: ClaudeHost = ClaudeHost {
        profiles: &Profiles,
        conversation_history: None,
        default_profile: "default",
        profile_env: |_| Ok(None),
        config_dir: |_| unreachable!(),
        transcripts_dir: |_, _| unreachable!(),
        config_dir_for_env: |_| None,
        user_file_for_env: |_| None,
        cache_dir: || CACHE.with(|dir| dir.path().to_path_buf()),
        write_atomic: |path, content| std::fs::write(path, content).map_err(|e| e.to_string()),
        child_session: || None,
        watch_processes: |_, _| unreachable!(),
        mcp_approval: |_| Arc::new(|_, _| false),
    };
}
