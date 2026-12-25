//! Dispatch-layer integration tests for the WebSocket session handler.
//!
//! Shared scaffolding (mock runtime sessions, `make_*` / `init_session*`
//! helpers, and the glob re-exports the tests reach for) lives in
//! [`support`]. The remaining files group the tests by responsibility.

pub(in crate::domain::ws_session) mod support;

pub(in crate::domain::ws_session) mod cell_lock_probe;
mod reader_spawn;
mod runtime_ownership;

mod app;
mod app_git_checkout;
mod bidirectional_controls;
mod codex_provider;
mod dispatch;
mod file_watcher;
mod followup_stop;
mod gate;
mod gate_cancellation;
mod gate_close_durability;
mod goal;
mod init;
mod model_effort;
mod nonblocking_gate;
mod permission;
mod permission_mode;
mod profile;
mod prompt;
mod prompt_launch;
mod provider;
mod restored_plan;
mod stale_model;
mod stream_reader;
mod stream_reader_background_agents;
mod stream_reader_background_tasks;
mod stream_reader_delta_flush;
mod stream_reader_interruption;
mod stream_reader_live_resume;
mod stream_reader_mcp;
mod stream_reader_peer_replies;
mod stream_reader_replies;
mod stream_reader_subagents;
