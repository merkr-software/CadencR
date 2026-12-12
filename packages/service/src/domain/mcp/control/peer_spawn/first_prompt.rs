//! The first prompt of a conversation another machine handed over: a
//! session's brief, followed by its caller, or a queued launch's own message.

use std::time::Duration;

use tokio::task::{JoinError, JoinHandle};

use super::super::mesh_follow::{self, dispatch_peer_prompt, persist_peer_prompt};
use crate::app_state::AppState;
use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest};
use crate::domain::sessions::user_messages::PersistedUserMessage;
use crate::domain::ws_session::protocol::NewProjectBranchPayload;
use crate::domain::ws_session::runtime::application::{dispatch_launch_prompt, LaunchPrompt};
use crate::error::AppError;

/// How long the answer waits for a queued launch's first prompt to be
/// delivered (worktree setup, agent start) before reporting it still running.
const LAUNCH_DISPATCH_WAIT: Duration = Duration::from_secs(10);

/// A queued launch's first prompt, still starting when the answer left: its
/// outcome comes later ([`settle`]).
pub(crate) type PendingPrompt = JoinHandle<Result<(), AppError>>;

/// The conversation's first prompt: a handed-over session's brief, already
/// persisted with the caller's wait for its turn, or a queued launch's
/// message, persisted by the prompt path.
pub(super) enum FirstPrompt {
    Brief {
        message: PersistedUserMessage,
        reply_wait_id: i64,
    },
    Launch(LaunchPrompt),
}

impl FirstPrompt {
    pub(super) fn reply_wait_id(&self) -> Option<i64> {
        match self {
            Self::Brief { reply_wait_id, .. } => Some(*reply_wait_id),
            Self::Launch(_) => None,
        }
    }
}

/// Where the conversation's first prompt lands.
pub(super) struct Target<'a> {
    pub(super) from_node: &'a str,
    pub(super) feature_id: i64,
    pub(super) session_id: i64,
}

pub(super) async fn first_prompt(
    state: &AppState,
    target: &Target<'_>,
    request: &PeerSpawnRequest,
    brief: String,
) -> Result<FirstPrompt, AppError> {
    let Some(source) = request.source_session_uuid.as_deref() else {
        return Ok(FirstPrompt::Launch(launch_prompt(request, brief)));
    };
    let message = persist_peer_prompt(
        state,
        target.feature_id,
        target.session_id,
        &brief,
        uuid::Uuid::new_v4(),
    )
    .await?;
    // Always armed: the brief's turn keeps the session followed (running)
    // until it ends, whether or not its end is delivered there.
    let waiter = mesh_follow::Waiter {
        node_id: target.from_node,
        source_session_uuid: source,
    };
    let reply_wait_id =
        mesh_follow::arm(&state.write_pool, waiter, target.session_id, message.id).await?;
    Ok(FirstPrompt::Brief {
        message,
        reply_wait_id,
    })
}

/// A queued launch's first prompt: the user's own message, as the composer
/// would have sent it. Its uuid follows from the launch's, so a second
/// delivery of the same launch reconciles with the first.
fn launch_prompt(request: &PeerSpawnRequest, text: String) -> LaunchPrompt {
    let key = request.idempotency_key.as_deref().unwrap_or_default();
    LaunchPrompt {
        text,
        attachments: request.attachments.clone(),
        new_project_branch: match &request.branch {
            PeerBranch::ProjectBranch { base } => {
                Some(NewProjectBranchPayload { base: base.clone() })
            }
            _ => None,
        },
        message_uuid: uuid::Uuid::new_v5(
            &uuid::Uuid::NAMESPACE_URL,
            format!("cadencr:mesh-launch:{key}").as_bytes(),
        ),
    }
}

/// How the first prompt went when the answer leaves.
pub(super) struct Dispatched {
    /// It could not be delivered; the conversation exists.
    pub(super) error: Option<String>,
    /// A brief still being delivered (nothing to wait on here).
    pub(super) brief_pending: bool,
    /// A launch's prompt still starting.
    pub(super) pending: Option<PendingPrompt>,
}

/// Deliver the first prompt; report its outcome when it settles in time,
/// else that it is still running.
pub(super) async fn dispatch(
    state: &AppState,
    target: &Target<'_>,
    first: FirstPrompt,
) -> Dispatched {
    let launch = match first {
        FirstPrompt::Brief {
            message,
            reply_wait_id,
        } => {
            let (error, brief_pending) = dispatch_peer_prompt(
                state,
                target.feature_id,
                target.session_id,
                message,
                Some(reply_wait_id),
            )
            .await;
            return Dispatched {
                error,
                brief_pending,
                pending: None,
            };
        }
        FirstPrompt::Launch(launch) => launch,
    };
    let (state, feature_id, session_id) = (state.clone(), target.feature_id, target.session_id);
    let mut task = tokio::spawn(async move {
        dispatch_launch_prompt(&state, feature_id, session_id, launch)
            .await
            .map(|outcome| outcome.delivery_confirmed())
    });
    match tokio::time::timeout(LAUNCH_DISPATCH_WAIT, &mut task).await {
        Ok(joined) => Dispatched {
            error: outcome_of(joined),
            brief_pending: false,
            pending: None,
        },
        Err(_) => Dispatched {
            error: None,
            brief_pending: false,
            pending: Some(task),
        },
    }
}

/// The pending prompt's final outcome: why it did not start, if it did not.
pub(crate) async fn settle(pending: PendingPrompt) -> Option<String> {
    outcome_of(pending.await)
}

fn outcome_of(joined: Result<Result<(), AppError>, JoinError>) -> Option<String> {
    match joined {
        Ok(Ok(())) => None,
        Ok(Err(error)) => Some(error.to_string()),
        Err(error) => Some(format!("delivery task failed: {error}")),
    }
}
