mod control_dispatch;
mod control_dispatch_config;
mod control_dispatch_payload;

use crate::domain::conversations::state::ConversationsContext;
use crate::domain::ws_session::runtime::prompt::resume_admission::ResumeAdmission;
use crate::error::AppError;
use control_dispatch_payload::replay_payload;
use prompt_outcome::PromptDispatchOutcome;

#[derive(Clone, Copy)]
enum PromptOrigin {
    Control {
        replay: bool,
    },
    UserQueue,
    /// The user's click on a button that stands for a prompt.
    UserAction,
    /// An automatic "continue" (persisted by its caller), admitted only as
    /// the start of its own turn while the conversation still waits for it.
    LiveResume(ResumeAdmission),
}

impl PromptOrigin {
    fn is_replay(self) -> bool {
        matches!(self, Self::Control { replay: true } | Self::LiveResume(_))
    }
    fn is_user(self) -> bool {
        matches!(self, Self::UserQueue)
    }
    fn resume_admission(self) -> Option<ResumeAdmission> {
        match self {
            Self::LiveResume(admission) => Some(admission),
            Self::Control { .. } | Self::UserQueue | Self::UserAction => None,
        }
    }
}

/// Inject a prompt into a session without a connected WS client.
///
/// `replay` controls whether the standard prompt path persists and broadcasts
/// the inbound text as a user message. MCP callers persist the user message
/// themselves (with agent-to-agent origin metadata) and pass `true` to suppress
/// the duplicate; the scheduler passes `false` so a user-authored scheduled
/// message is persisted and mirrored to clients like any other user message.
#[cfg(test)]
pub(crate) async fn dispatch_control_prompt(
    app_state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    text: &str,
    replay: bool,
) -> Result<PromptDispatchOutcome, AppError> {
    dispatch_control_prompt_with_message_uuid(app_state, feature_id, session_id, text, replay, None)
        .await
}

pub(crate) async fn dispatch_control_prompt_with_message_uuid(
    app_state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    text: &str,
    replay: bool,
    message_uuid: Option<uuid::Uuid>,
) -> Result<PromptDispatchOutcome, AppError> {
    let payload = replay_payload(session_id, text, None, replay, message_uuid);
    control_dispatch::dispatch(
        app_state,
        feature_id,
        session_id,
        payload,
        PromptOrigin::Control { replay },
    )
    .await
}

/// Send an automatic "continue" its caller persisted under `message_uuid`.
/// Fails with [`superseded`](crate::domain::ws_session::runtime::prompt::resume_admission::superseded)
/// when the conversation moved on since `admission` was taken.
pub(crate) async fn dispatch_live_resume_prompt(
    app_state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    text: &str,
    message_uuid: uuid::Uuid,
    admission: ResumeAdmission,
) -> Result<PromptDispatchOutcome, AppError> {
    let payload = replay_payload(session_id, text, None, true, Some(message_uuid));
    control_dispatch::dispatch(
        app_state,
        feature_id,
        session_id,
        payload,
        PromptOrigin::LiveResume(admission),
    )
    .await
}

/// The first prompt of a launch another machine queued for this one: sent as
/// the user's own message (persisted and broadcast by the prompt path), with
/// the composer's attachments and "from branch" setup.
pub(crate) struct LaunchPrompt {
    pub text: String,
    pub attachments: Vec<crate::domain::ws_session::protocol::PromptAttachmentPayload>,
    pub new_project_branch: Option<crate::domain::ws_session::protocol::NewProjectBranchPayload>,
    /// Derived from the launch's idempotency key: a second dispatch of the
    /// same launch reconciles with the message already persisted.
    pub message_uuid: uuid::Uuid,
}

pub(crate) async fn dispatch_launch_prompt(
    state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    launch: LaunchPrompt,
) -> Result<PromptDispatchOutcome, AppError> {
    let mut payload = replay_payload(
        session_id,
        &launch.text,
        None,
        false,
        Some(launch.message_uuid),
    );
    payload.attachments = launch.attachments;
    payload.new_project_branch = launch.new_project_branch;
    control_dispatch::dispatch(
        state,
        feature_id,
        session_id,
        payload,
        PromptOrigin::Control { replay: false },
    )
    .await
}

/// A user-authored queued prompt updates the workspace selection once delivered.
pub(crate) async fn dispatch_queued_user_prompt(
    state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    text: &str,
    message_uuid: uuid::Uuid,
) -> Result<PromptDispatchOutcome, AppError> {
    let payload = replay_payload(session_id, text, None, false, Some(message_uuid));
    control_dispatch::dispatch(
        state,
        feature_id,
        session_id,
        payload,
        PromptOrigin::UserQueue,
    )
    .await
}

/// The prompt a button stands for. Returns once the agent took it: whoever
/// clicked waits for that, not for the turn.
pub(crate) async fn dispatch_user_action_prompt(
    state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    text: &str,
    message_uuid: uuid::Uuid,
) -> Result<PromptDispatchOutcome, AppError> {
    let payload = replay_payload(session_id, text, None, false, Some(message_uuid));
    control_dispatch::dispatch(
        state,
        feature_id,
        session_id,
        payload,
        PromptOrigin::UserAction,
    )
    .await
}

mod gate_clear_ahead;
pub(crate) use gate_clear_ahead::clear_gate_ahead;
mod permission;
mod permission_context;
mod permission_pending;
pub(crate) use permission_pending::clear_answered_gate;
mod permission_user_message;
pub(crate) use permission::respond_permission;
pub(crate) use permission_context::PermissionContext;

mod pending_gate;
pub(crate) use pending_gate::{mark_agent_resumed, mark_awaiting_user};

mod prompt_outcome;
mod restored_gate;
mod restored_plan;
mod restored_question;
