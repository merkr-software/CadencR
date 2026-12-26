pub mod auto_name;
pub mod control_routes;
pub(crate) mod feature_envelopes;
pub mod handler;
pub mod permissions;
pub mod persistence;
pub mod persistence_health;
pub mod protocol;
pub mod routes;
pub(crate) mod runtime;
pub mod sender_registry;
pub mod slash_commands;
pub(crate) mod stream_readers;
pub mod user_shell_runs;

// Keep the existing public path for callers of the service library.
pub use crate::domain::agents::question_answers;
