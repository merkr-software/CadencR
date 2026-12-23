//! WebSocket prompt decoding, request correlation and user-shell routing.
mod prompt_send;
mod prompt_send_entry;
mod prompt_send_pending;
mod prompt_send_refusal;
mod prompt_validation;
mod user_shell;

#[allow(unused_imports)]
pub(crate) use super::super::runtime::prompt::spawn_stream_reader;
pub(in crate::domain::ws_session) use super::super::runtime::prompt::{
    mark_agent_running, user_shell_recovery,
};
pub(crate) use super::super::runtime::prompt::{
    permission_response_channel, persist_and_publish_user_message, CanonicalUserMessageMode,
    CanonicalUserMessageRequest, PermissionResponse, PermissionResponseSender, WsBridgeCanUseTool,
};
pub(crate) use prompt_send_entry::handle_prompt_send;
pub(crate) use user_shell::parse_user_shell_command;
