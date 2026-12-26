//! Domain-level dispatch: route a `WsEnvelope` to the matching per-domain
//! and per-action handler. Kept separate from the connection loop so the
//! routing table is the only thing that grows when new actions land.

use tracing::info;

use crate::domain::conversations::state::ConversationsContext;
use crate::domain::ws_session::protocol::{
    canonical_session_command_action, WsEnvelope, WsSessionCommandAction as Command,
};

use super::helpers::send_error;
use super::transport::Lane;
use super::types::{new_sdk_sessions, SdkSessions, WsSender};
use super::{
    commands, session_branch, session_compact, session_control as control, session_data,
    session_gate, session_init, session_prompt,
};

/// The lane a client's command runs on.
pub(crate) fn command_lane(envelope: &WsEnvelope) -> Lane {
    match envelope.domain.as_str() {
        "commands" => Lane::ConcurrentRead,
        "session" => match canonical_session_command_action(&envelope.action) {
            Some(
                Command::Interrupt
                | Command::Suspend
                | Command::Resume
                | Command::PermissionRespond
                | Command::GateClose,
            ) => Lane::Control,
            Some(
                Command::HistoryGet
                | Command::HistoryAdd
                | Command::DraftGet
                | Command::DraftSave
                | Command::ConfigGet,
            ) => Lane::Neutral,
            _ => Lane::Ordered,
        },
        _ => Lane::Ordered,
    }
}

/// Run a client's command. The runtime it touched is dropped when nothing
/// runs in it and nobody looks at it.
pub(crate) async fn run_command(
    envelope: WsEnvelope,
    sender: &WsSender,
    app_state: &ConversationsContext,
) {
    let touched = dispatch_envelope(envelope, sender, &new_sdk_sessions(), app_state).await;
    if let Some(session_id) = touched {
        app_state
            .session_runtimes
            .prune_session(session_id, &app_state.ws_feature_senders)
            .await;
    }
}

/// The client behind `sender` is gone: it no longer looks at any conversation.
pub(crate) async fn leave(sender: &WsSender, app_state: &ConversationsContext) {
    app_state.ws_feature_senders.unregister_sender(sender).await;
    app_state
        .session_runtimes
        .prune_unobserved(&app_state.ws_feature_senders)
        .await;
}

/// Dispatch an envelope to the appropriate domain handler.
pub(super) async fn dispatch_envelope(
    envelope: WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> Option<i64> {
    info!(domain = %envelope.domain, action = %envelope.action, id = %envelope.id, "received envelope");
    match envelope.domain.as_str() {
        "session" => handle_session_action(envelope, sender, sdk_sessions, app_state).await,
        "commands" => {
            commands::handle_commands_action(envelope, sender).await;
            None
        }
        unknown => {
            send_error(
                sender,
                &envelope.id,
                "UNKNOWN_DOMAIN",
                &format!("Unknown domain: {unknown}"),
            );
            None
        }
    }
}

/// Handle session domain actions.
async fn handle_session_action(
    envelope: WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> Option<i64> {
    let Some(action) = canonical_session_command_action(&envelope.action) else {
        send_error(
            sender,
            &envelope.id,
            "UNKNOWN_ACTION",
            &format!("Unknown session action: {}", envelope.action),
        );
        return None;
    };
    if matches!(action, Command::Init) {
        return session_init::handle_init(envelope, sender, sdk_sessions, app_state).await;
    }
    let session_id = envelope
        .payload
        .get("session_id")
        .and_then(|id| id.as_str())
        .and_then(|id| id.parse::<i64>().ok());
    // Every command resolves the service-owned cell. The connection's candidate
    // exists only until init binds a session and never owns a live process.
    let canonical = match envelope
        .payload
        .get("session_id")
        .and_then(|id| id.as_str())
        .and_then(|id| id.parse::<i64>().ok())
    {
        Some(id) => app_state.session_runtimes.get(id).await,
        None => None,
    };
    let sdk_sessions = canonical.as_ref().unwrap_or(sdk_sessions);
    match action {
        Command::Init => unreachable!("init handled before canonical command dispatch"),
        Command::PromptSend => {
            session_prompt::handle_prompt_send(envelope, sender, sdk_sessions, app_state).await
        }
        Command::PermissionRespond => {
            control::handle_permission_respond(envelope, sender, sdk_sessions, app_state).await
        }
        Command::GateClose => {
            session_gate::handle_gate_close(envelope, sender, sdk_sessions, app_state).await
        }
        Command::ProviderSet => {
            control::handle_provider_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::ModelSet => {
            control::handle_model_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::ModeSet => {
            control::handle_mode_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::AccessModeSet => {
            control::handle_access_mode_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::EffortSet => {
            control::handle_effort_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::ConfigGet => {
            control::handle_session_config_get(envelope, sender, sdk_sessions, app_state).await
        }
        Command::ConfigSet => {
            control::handle_session_config_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::FastModeSet => {
            control::handle_fast_mode_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::ProfileSet => {
            control::handle_profile_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::RuntimeOverridesSet => {
            control::handle_runtime_overrides_set(envelope, sender, sdk_sessions, app_state).await
        }
        Command::Interrupt => {
            control::handle_interrupt(envelope, sender, sdk_sessions, app_state).await
        }
        Command::BranchRewind => {
            session_branch::handle_rewind(envelope, sender, sdk_sessions, app_state).await
        }
        Command::BranchFork => {
            session_branch::handle_fork(envelope, sender, sdk_sessions, app_state).await
        }
        Command::Suspend => {
            control::handle_suspend(envelope, sender, sdk_sessions, app_state).await
        }
        Command::Resume => control::handle_resume(envelope, sender).await,
        Command::Destroy => {
            control::handle_destroy(envelope, sender, sdk_sessions, app_state).await
        }
        Command::Compact => {
            session_compact::handle_compact(envelope, sender, sdk_sessions, app_state).await
        }
        Command::Delete => control::handle_delete(envelope, sender, sdk_sessions, app_state).await,
        Command::Clear => control::handle_clear(envelope, sender, sdk_sessions, app_state).await,
        Command::HistoryGet => session_data::handle_history_get(envelope, sender, app_state).await,
        Command::HistoryAdd => session_data::handle_history_add(envelope, sender, app_state).await,
        Command::DraftGet => session_data::handle_draft_get(envelope, sender, app_state).await,
        Command::DraftSave => session_data::handle_draft_save(envelope, sender, app_state).await,
        Command::RetryWorktreeSetup => {
            control::handle_retry_worktree_setup(envelope, sender, app_state).await
        }
    }
    session_id
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_command_runs_on_its_lane() {
        for (domain, actions, expected) in [
            (
                "session",
                &[
                    "interrupt",
                    "suspend",
                    "resume",
                    "permission.respond",
                    "gate.close",
                ][..],
                Lane::Control,
            ),
            (
                "session",
                &[
                    "history.add",
                    "history.get",
                    "draft.save",
                    "draft.get",
                    "config.get",
                ],
                Lane::Neutral,
            ),
            (
                "session",
                &[
                    "init",
                    "prompt.send",
                    "compact",
                    "destroy",
                    "model.set",
                    "branch.rewind",
                    "codex_permission_mode.set",
                    "unknown",
                ],
                Lane::Ordered,
            ),
            ("commands", &["get"], Lane::ConcurrentRead),
            ("other", &["interrupt"], Lane::Ordered),
        ] {
            for action in actions {
                let envelope = WsEnvelope::new(domain, *action, serde_json::json!({}));
                assert_eq!(command_lane(&envelope), expected, "{domain}.{action}");
            }
        }
    }
}
