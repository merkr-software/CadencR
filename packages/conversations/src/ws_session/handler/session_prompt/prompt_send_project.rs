use axum::http::StatusCode;

use crate::error::AppError;
use crate::state::ConversationsContext;
use crate::ws_session::protocol::{PromptSendPayload, WsEnvelope};
use cadencr_projects::features::provisional;

use super::super::{send_error, SdkSessions, WsSender};

/// Attach a conversation not started yet to its project, for good, now that
/// its first prompt is accepted. `false` when the prompt was refused and
/// reported: the conversation is then as it was.
pub(super) async fn join_project(
    payload: &PromptSendPayload,
    envelope: &WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> bool {
    report(
        attach(payload, sdk_sessions, app_state).await,
        envelope,
        sender,
    )
}

/// Whether the prompt's session is still the one its composer opened. A changed
/// project closes that of a conversation not started yet: asked before anything
/// else, or the prompt is refused for a missing session, which says nothing of
/// the project.
pub(super) async fn kept_its_project(
    payload: &PromptSendPayload,
    envelope: &WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> bool {
    let checked = match payload.session_id.parse::<i64>() {
        Ok(id) if !sdk_sessions.lock().await.contains_key(&id) => {
            refuse_closed(id, payload.project_id, app_state).await
        }
        _ => Ok(()),
    };
    report(checked, envelope, sender)
}

fn report(result: Result<(), AppError>, envelope: &WsEnvelope, sender: &WsSender) -> bool {
    let Err(error) = result else {
        return true;
    };
    let code = error.coded_error_or("PROMPT_NOT_SENT");
    send_error(sender, &envelope.id, code, &error.to_string());
    false
}

async fn attach(
    payload: &PromptSendPayload,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) -> Result<(), AppError> {
    let Ok(session_id) = payload.session_id.parse::<i64>() else {
        return Ok(());
    };
    let open = sdk_sessions
        .lock()
        .await
        .get(&session_id)
        .map(|handle| handle.feature_id);
    if let Some(feature_id) = open {
        return provisional::attach(&app_state.projects, feature_id, payload.project_id).await;
    }
    refuse_closed(session_id, payload.project_id, app_state).await
}

/// `session_id` is not open. A conversation not started yet refuses its prompt:
/// let through, it could start before anything attached it. The usual cause is
/// a project just changed on another device, which closes the session.
async fn refuse_closed(
    session_id: i64,
    shown_project_id: Option<i64>,
    app_state: &ConversationsContext,
) -> Result<(), AppError> {
    let project_id: Option<i64> = sqlx::query_scalar(
        "SELECT f.project_id FROM agent_sessions s JOIN features f ON f.id = s.feature_id \
         WHERE s.id = ? AND f.status = 'provisional'",
    )
    .bind(session_id)
    .fetch_optional(&app_state.read_pool)
    .await?;
    match project_id {
        None => Ok(()),
        Some(project_id) if shown_project_id.is_some_and(|shown| shown != project_id) => {
            Err(provisional::project_changed())
        }
        Some(_) => Err(AppError::coded(
            StatusCode::CONFLICT,
            "SESSION_NOT_FOUND",
            "This conversation's session was closed. Send again to open it.",
        )),
    }
}
