//! WebSocket session handler entry point.
//!
//! Production code is split across cohesive submodules:
//!
//! - [`types`] — `SdkHandle`, `QueryState`, `SessionConfig`, channel/lock
//!   type aliases held by `handle_connection`.
//! - [`helpers`] — small utilities (permission-mode parsing, `send_error`,
//!   `persist_and_close_query`) shared across handlers.
//! - [`dispatch`] — routing of a client's `session` and `commands` envelopes
//!   to the matching handler, and the lane each runs on.
//! - [`transport`] — the pump of the app's socket (`crate::app_socket`):
//!   command lanes, rate limit, outbound queue and final drain.
//!
//! The dispatch-layer integration tests live in the [`tests`] submodule.
//! They are grouped by responsibility into thematic files under `tests/`
//! and exercise the public surface this module re-exports.

pub(crate) use super::runtime::access;
mod active_turns;
pub(in crate::domain::ws_session) mod commands;
mod dispatch;
mod fast_mode_support;
pub(crate) use super::runtime::helpers;

mod session_branch;
mod session_compact;
mod session_compact_lifecycle;
mod session_compact_pending;
mod session_control;
mod session_data;
mod session_gate;
mod session_init;
pub(crate) use super::runtime::session_init_resume;
mod session_init_worktree;
pub(crate) use super::runtime::session_profile;
pub(crate) mod session_prompt;
pub(crate) use super::runtime::session_runtime_config;
mod thinking_effort;
pub(crate) mod transport;
mod types;

pub(crate) use dispatch::{command_lane, leave, run_command};
pub(crate) use session_control::{
    change_live_goal, owner_sessions, stop_session, suspend_session, AGENT_STARTING,
    NOTHING_TO_STOP,
};
pub(crate) use session_gate::{close_gate, notify_gate_closed_on_quit, GateCloseRequest};
pub use session_prompt::user_shell_recovery::recover_user_shell_context;
pub(in crate::domain::ws_session) use transport::let_controls_through;

#[cfg(test)]
pub(crate) use session_control::handle_permission_respond;

// Public type for crate-wide use (referenced via `handler::SdkHandle`).
pub use types::SdkHandle;
pub(crate) use types::{new_sdk_sessions, SdkSessions, WsSender};

// Process-global registry of which connection owns each session's live turn.
// Held on `ConversationsState` so cross-device permission/question/plan answers and the
// synchronized turn timer can resolve the authoritative owner.
pub use active_turns::ActiveTurnRegistry;

// Re-export the cross-submodule helpers and types into the `handler` module
// scope so the sibling production submodules can reach them via `super::*`
// (e.g. `super::send_error`, `super::WsSender`). These are load-bearing for
// the per-action handlers, not test-only wiring.
#[allow(unused_imports)]
use dispatch::dispatch_envelope;
#[allow(unused_imports)]
use helpers::{
    default_permission_mode, default_permission_mode_wire, parse_permission_mode, parse_session_id,
    persist_and_close_query, post_plan_approval_mode_wire, seed_known_subagents, send_error,
    send_runtime_session_id,
};
#[allow(unused_imports)]
use types::{QueryState, SessionConfig};

// Exception to the inline-rust-tests rule: this dispatch-layer test suite is a
// single ~2.5k-line integration suite that cannot stay inline without breaching
// the 400-line file-size cap, so it lives in a `tests/` subtree grouped by
// responsibility. The file-size rule takes precedence here.
#[cfg(test)]
pub(in crate::domain::ws_session) mod tests;
