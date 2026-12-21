#![allow(clippy::single_match)]

pub use cadencr_app_paths as app_paths;
pub mod atomic_file;
pub mod bounded_command;
pub mod capped_read;
pub use cadencr_agent_api::cli_stderr;
pub mod cross_machine_id;
pub mod data_roots;
pub mod db;
pub mod discard;
pub mod disk_space;
pub mod document_file;
pub mod env_file;
pub mod file_digest;
pub mod file_watch;
pub use cadencr_agent_api::frontmatter;
pub mod fs_durability;
pub mod git_cli;
pub mod git_context;
pub mod git_z;
pub mod http_relay;
pub mod ignore_watch;
pub mod image_file;
pub(crate) mod json_input;
pub use cadencr_agent_api::keyed_locks;
pub mod login_env;
pub mod login_shell;
pub mod markup;
pub mod migrate;
pub mod no_replace_rename;
pub mod path_rebase;
pub mod private_temp;
pub mod process_group;
pub mod process_table;
pub mod quarantine;
pub mod security;
pub mod service_log;
pub mod setup_log;
pub mod singleflight;
pub mod slug;
pub mod ssh_env;
pub mod startup_progress;
pub mod terminal_shell;
#[cfg(test)]
pub(crate) mod test_db;
#[cfg(test)]
pub(crate) mod test_dirs;
#[cfg(test)]
pub mod test_env;
#[cfg(all(test, unix))]
pub mod test_processes;
#[cfg(test)]
pub(crate) mod test_query_plan;
#[cfg(test)]
pub(crate) mod test_tracing;
pub mod trash;
pub mod user_shell;
pub mod watch_limits;
pub mod worktree_paths;

pub mod registry_catalog_cache;
