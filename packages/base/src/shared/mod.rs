#![allow(clippy::single_match)]

pub use cadencr_app_paths as app_paths;
pub mod atomic_file;
pub mod bearer_token;
pub mod bounded_command;
pub mod capped_read;
pub use cadencr_agent_api::cli_stderr;
pub mod cross_machine_id;
pub mod data_roots;
pub mod db;
pub mod dev_hosts;
pub mod discard {
    //! Named ways to drop a `Result` on purpose.
    //!
    //! The crate denies `clippy::let_underscore_must_use` (see `lib.rs`), so a bare
    //! `let _ = fallible();` does not compile. An intentional discard goes through
    //! one of these helpers instead, which states why nobody needs the error, or
    //! carries a `#[expect(..., reason = "...")]` when no helper fits.

    use std::fmt::Display;

    pub use cadencr_agent_api::discard::{IgnoreClosed, KeepFirst, SendIgnoreClosed};

    /// A WebSocket write fails once the peer's connection is gone; the socket's
    /// read loop observes the same loss and ends the session.
    pub trait IgnoreSocketClosed {
        fn ignore_closed(self);
    }

    impl IgnoreSocketClosed for Result<(), axum::Error> {
        fn ignore_closed(self) {}
    }

    pub use cadencr_process::cleanup;

    /// A notice for the process's stderr when `tracing` cannot carry it: a failure
    /// of the log itself. `eprintln!` would panic on a closed stderr (`EPIPE`);
    /// here a stderr nobody reads any more just drops the notice, since nothing
    /// else is left to tell.
    pub fn stderr_notice(notice: impl Display) {
        use std::io::Write as _;
        drop(writeln!(std::io::stderr(), "{notice}"));
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn cleanup_accepts_failures() {
            cleanup(Err::<(), _>("already gone"), "test step");
            cleanup(Ok::<_, String>(()), "test step");
        }
    }
}
pub mod diagnostics;
pub mod disk_cache;
pub mod disk_space;
pub mod document_file;
pub mod env_file;
pub mod file_digest;
pub mod file_stamp;
pub mod file_tree_watch;
pub mod file_watch;
pub use cadencr_agent_api::frontmatter;
pub mod git_cli;
pub mod git_context;
pub mod git_z;
pub mod http_relay;
pub mod ignore_watch;
pub mod image_file;
pub mod json_input;
pub use cadencr_agent_api::keyed_locks;
pub mod local_zone;
pub mod login_env;
pub mod login_shell;
pub mod markup;
pub mod migrate;
pub mod no_replace_rename;
pub mod parallel_walk;
pub mod path_rebase;
pub mod path_scope;
pub mod private_temp;
pub use cadencr_process::{process_group, process_table, process_usage};
pub mod quarantine;
pub mod secure_fs;
pub mod security;
pub mod service_log;
pub mod setup_log;
pub mod shutdown_flag;
pub use cadencr_agent_api::singleflight;
pub mod slug;
pub mod ssh_env;
pub mod startup_progress;
pub mod terminal_shell;
#[cfg(any(test, feature = "test-support"))]
pub mod test_db;
#[cfg(any(test, feature = "test-support"))]
pub mod test_dirs;
#[cfg(any(test, feature = "test-support"))]
pub use cadencr_process::test_env;
#[cfg(all(unix, any(test, feature = "test-support")))]
pub use cadencr_process::test_processes;
#[cfg(any(test, feature = "test-support"))]
pub mod test_query_plan;
#[cfg(any(test, feature = "test-support"))]
pub use cadencr_process::test_tracing;
pub mod trash;
pub mod user_shell;
pub mod watch_limits;
pub mod worktree_paths;
pub mod ws_envelope;
pub mod ws_upgrade;
