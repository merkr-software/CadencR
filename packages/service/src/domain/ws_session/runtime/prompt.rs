mod bridge;
mod bridge_user_message;
pub(in crate::domain::ws_session) mod content;
mod conversation_references;
mod directives;
mod errors;
mod followup_delivery;
mod followup_dispatch;
mod followup_turn;
pub(in crate::domain::ws_session) mod followup_withdrawal;
pub(in crate::domain::ws_session) mod mcp_servers;
mod permission_responses;
mod prompt_checkpoint;
pub(in crate::domain::ws_session) mod prompt_followup;
mod prompt_origin;
pub(in crate::domain::ws_session) mod prompt_pending;
mod prompt_pending_mcp;
pub(in crate::domain::ws_session) mod prompt_pending_prewarm;
mod prompt_receipt;
mod prompt_resume_resolution;
pub(in crate::domain::ws_session) mod prompt_runtime_config;
pub(in crate::domain::ws_session) mod prompt_selection_sync;
mod prompt_status;
pub(in crate::domain::ws_session) mod prompt_worktree;
mod prompt_worktree_rename;
pub(in crate::domain::ws_session) mod respawn_deferral;
pub(crate) mod resume_admission;
mod runtime_hold;
pub(crate) mod runtime_hold_registry;
mod runtime_mcp;
pub(crate) use runtime_mcp::McpSettings;
mod stream_diagnostics;
mod stream_reader;
mod stream_reader_after_turn;
mod stream_reader_background_work;
mod stream_reader_catch_up;
mod stream_reader_forward;
mod stream_reader_goal;
mod stream_reader_idle;
mod stream_reader_live_resume;
mod stream_reader_mode_change;
mod stream_reader_persistence_health;
mod stream_reader_quota;
mod stream_reader_replies;
mod stream_reader_reported_state;
pub(in crate::domain::ws_session) mod stream_reader_resume;
mod stream_reader_subagents;
mod stream_reader_task;
mod stream_reader_task_completion;
mod stream_reader_task_error;
mod stream_reader_task_event;
mod stream_reader_task_event_phases;
mod stream_reader_task_gate;
mod stream_reader_task_lifecycle;
mod stream_reader_turn_state;
mod stream_reader_usage;
mod user_message_delivery;
pub(in crate::domain::ws_session) mod user_selection;
pub(in crate::domain::ws_session) mod user_shell_context;
pub(in crate::domain::ws_session) mod user_shell_local;
pub(in crate::domain::ws_session) mod user_shell_payload;
pub(in crate::domain::ws_session) mod user_shell_recovery;

pub(crate) use bridge::PermissionResponse;
pub(crate) use bridge::WsBridgeCanUseTool;
#[cfg(test)]
pub(crate) use permission_responses::PermissionResponseWaiters;
pub(crate) use permission_responses::{
    permission_response_channel, PermissionDeliveryError, PermissionResponseSender,
    PermissionWaiter,
};
pub(in crate::domain::ws_session) use prompt_origin::prompt_origin;
#[cfg(test)]
pub(crate) use prompt_pending_prewarm::TEST_TURN as PREWARM_TEST_TURN;
pub(crate) use prompt_pending_prewarm::{
    close_for_quit as close_prewarm_for_quit, close_on_shutdown as close_prewarm_on_shutdown,
    on_service_start as prewarm_on_service_start,
    release_deleted_feature as release_deleted_prewarm,
};
pub(in crate::domain::ws_session) use prompt_status::mark_agent_running;
#[allow(unused_imports)]
pub(crate) use stream_reader::spawn_stream_reader;
pub(crate) use user_message_delivery::{
    persist_and_publish_user_message, publish_user_message, CanonicalUserMessageMode,
    CanonicalUserMessageRequest,
};
