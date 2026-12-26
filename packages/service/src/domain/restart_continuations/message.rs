//! The system-generated prompt that resumes an interrupted conversation.
use crate::domain::ws_session::runtime::prompt::publish_user_message;

use std::borrow::Cow;
use std::time::Duration;

use uuid::Uuid;

use crate::domain::conversations::state::ConversationsContext;
use crate::domain::feature_events::FeatureEventAction;
use crate::domain::sessions::user_messages::{
    persist_user_message, update_delivery_state, NewUserMessage, PersistedUserMessage,
};
use crate::domain::ws_session::runtime::application::{
    dispatch_control_prompt_with_message_uuid, dispatch_live_resume_prompt,
};
use crate::domain::ws_session::runtime::prompt::resume_admission::ResumeAdmission;
use crate::error::AppError;

use super::store::PendingContinuation;

/// What the agent is told when a turn was cut off. It names what was lost
/// (the running command, background work, a pending question) so the agent
/// re-checks or re-asks instead of assuming it finished. The message identity
/// is stable per continuation, so each continuation's text must be too.
pub(super) const CONTINUE_PROMPT: &str = "Cadencr restarted while you were working (an app \
update or restart), which interrupted your previous turn. Any command, background task, or \
sub-agent that was still running was stopped, and any question or permission request you were \
waiting on the user for was lost. Continue where you left off: re-run anything that was \
interrupted if it is still needed, and ask again anything you were waiting on the user for.";

/// What the agent is told when its turn had ended but the work it left
/// running between turns was stopped: its runtime would have started the
/// next turn once that work settled, and now never will.
pub(super) const BACKGROUND_WORK_PROMPT: &str = "Cadencr was quit or restarted (an app update \
or restart) after your previous turn ended, while work you had left running was still \
pending: every background command, agent, or monitor was stopped before it finished, and any \
wake-up you had scheduled was cancelled, so you will not be notified about them. Check what \
that work managed to do, re-run what you still need, and finish your task.";

/// The most stopped tasks a prompt lists by name.
const LISTED_TASKS: usize = 20;

/// The prompt for one captured continuation. Stable per continuation, like
/// its message identity: it reads only what the capture recorded. Background
/// work lists the tasks the record named, which were running when Cadencr
/// began to stop them.
pub(super) fn prompt_for(continuation: &PendingContinuation) -> Cow<'static, str> {
    if !continuation.background_work() {
        return CONTINUE_PROMPT.into();
    }
    let tasks: Vec<&str> = continuation.stopped_tasks().collect();
    if tasks.is_empty() {
        return BACKGROUND_WORK_PROMPT.into();
    }
    let mut prompt = format!(
        "{BACKGROUND_WORK_PROMPT}\n\nThe background tasks still running when Cadencr began to \
stop them:"
    );
    for task in tasks.iter().take(LISTED_TASKS) {
        prompt.push_str("\n- ");
        prompt.push_str(task);
    }
    if tasks.len() > LISTED_TASKS {
        prompt.push_str(&format!("\n- and {} more", tasks.len() - LISTED_TASKS));
    }
    prompt.into()
}

/// `agent_message_origins.note` of the prompt; the frontend renders a message
/// with this note as an automatic resume rather than as the user's words.
pub(super) const ORIGIN_NOTE: &str = "restart_continuation";

/// Deadlock backstop for one resume, not a latency budget: the prompt path
/// spawns the provider process, which can be slow on a cold start.
const DISPATCH_TIMEOUT: Duration = Duration::from_secs(300);

/// Stable per continuation, so a pass that runs twice reuses the message
/// instead of sending a second one.
pub(super) fn message_uuid(continuation_id: i64) -> Uuid {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("cadencr:restart-continuation:{continuation_id}").as_bytes(),
    )
}

/// Persist the prompt (marked system-generated), show it to connected
/// clients, then start the turn that resumes the provider session.
pub(super) async fn deliver(
    state: &ConversationsContext,
    continuation: &PendingContinuation,
) -> Result<(), AppError> {
    deliver_prompt(
        state,
        Continuation {
            feature_id: continuation.feature_id,
            session_id: continuation.session_id,
            prompt: prompt_for(continuation),
            message_uuid: message_uuid(continuation.id),
            origin_note: ORIGIN_NOTE,
            admission: None,
        },
    )
    .await
}

/// One system-generated prompt that resumes a conversation.
pub(super) struct Continuation {
    pub feature_id: i64,
    pub session_id: i64,
    pub prompt: Cow<'static, str>,
    pub message_uuid: Uuid,
    /// `agent_message_origins.note`: how the frontend words the resume.
    pub origin_note: &'static str,
    /// For a resume decided while the service kept running: the conversation
    /// it expects, re-checked where prompts are admitted.
    pub admission: Option<ResumeAdmission>,
}

/// Persist `continuation`'s prompt, show it to connected clients, then start
/// the turn that resumes the provider session.
pub(super) async fn deliver_prompt(
    state: &ConversationsContext,
    continuation: Continuation,
) -> Result<(), AppError> {
    let Continuation {
        feature_id,
        session_id,
        prompt,
        message_uuid,
        origin_note,
        admission,
    } = continuation;
    let message = persist(state, session_id, message_uuid, &prompt, origin_note).await?;
    let origin =
        crate::domain::sessions::repository::get_message_origin(&state.write_pool, message.id)
            .await?;
    publish_user_message(
        &state.ws_feature_senders,
        None,
        feature_id,
        &message,
        origin,
        false,
    )
    .await
    .map_err(|error| AppError::internal(error.to_string()))?;
    if message.inserted {
        state
            .projects
            .feature_events_tx
            .emit(feature_id, None, FeatureEventAction::Reordered);
    }
    let dispatch = async {
        match admission {
            Some(admission) => {
                dispatch_live_resume_prompt(
                    state,
                    feature_id,
                    session_id,
                    &prompt,
                    message_uuid,
                    admission,
                )
                .await
            }
            None => {
                dispatch_control_prompt_with_message_uuid(
                    state,
                    feature_id,
                    session_id,
                    &prompt,
                    true,
                    Some(message_uuid),
                )
                .await
            }
        }
    };
    let result = match tokio::time::timeout(DISPATCH_TIMEOUT, dispatch).await {
        Ok(result) => result.map(|outcome| outcome.delivery_confirmed()),
        Err(_) => Err(AppError::internal(format!(
            "resuming the conversation timed out after {}s",
            DISPATCH_TIMEOUT.as_secs()
        ))),
    };
    if let Err(error) = &result {
        update_delivery_state(
            &state.write_pool,
            session_id,
            &message_uuid.to_string(),
            "delivery_failed",
        )
        .await
        .map_err(|state_error| {
            AppError::internal(format!(
                "{error}; the prompt's delivery state could not be saved either: {state_error}"
            ))
        })?;
    }
    result
}

async fn persist(
    state: &ConversationsContext,
    session_id: i64,
    message_uuid: Uuid,
    content: &str,
    origin_note: &str,
) -> Result<PersistedUserMessage, AppError> {
    let mut tx = state.write_pool.begin().await?;
    let message = persist_user_message(
        &mut tx,
        NewUserMessage {
            session_id,
            content,
            message_uuid,
            delivery_state: Some("pending_agent"),
        },
    )
    .await?;
    if message.inserted {
        sqlx::query(
            "INSERT INTO agent_message_origins (message_id, origin_kind, note)
             VALUES (?, 'system_generated', ?)",
        )
        .bind(message.id)
        .bind(origin_note)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn background(stopped_tasks: Option<String>) -> PendingContinuation {
        PendingContinuation {
            id: 1,
            session_id: 1,
            app_version: None,
            intent: "resume".into(),
            kind: "background".into(),
            feature_id: 1,
            project_id: 1,
            feature_title: String::new(),
            feature_archived: false,
            has_resume_id: true,
            stopped_tasks,
        }
    }

    #[test]
    fn a_background_continuation_names_the_tasks_it_stopped() {
        let prompt = prompt_for(&background(Some(
            "Commit the staged changes\nWatch the logs".into(),
        )));
        assert!(prompt.starts_with(BACKGROUND_WORK_PROMPT), "{prompt}");
        assert!(
            prompt.ends_with("stop them:\n- Commit the staged changes\n- Watch the logs"),
            "{prompt}"
        );
        assert_eq!(prompt_for(&background(None)), BACKGROUND_WORK_PROMPT);

        let many = (0..LISTED_TASKS + 3)
            .map(|task| format!("task {task}"))
            .collect::<Vec<_>>()
            .join("\n");
        let prompt = prompt_for(&background(Some(many)));
        assert!(prompt.ends_with("- task 19\n- and 3 more"), "{prompt}");
        assert!(!prompt.contains("task 20"), "{prompt}");
    }

    #[test]
    fn each_continuation_has_its_own_stable_message_uuid() {
        assert_eq!(message_uuid(4), message_uuid(4));
        assert_ne!(message_uuid(4), message_uuid(5));
    }

    #[tokio::test]
    async fn the_prompt_is_persisted_once_as_a_system_generated_message() {
        let (pool, _, feature_id) = crate::domain::conversations::test_support::fixture().await;
        let session_id = super::super::store::tests::session(&pool, feature_id, "paused").await;
        let state = ConversationsContext::quiet(pool.clone());

        let first = persist(
            &state,
            session_id,
            message_uuid(1),
            CONTINUE_PROMPT,
            ORIGIN_NOTE,
        )
        .await
        .unwrap();
        let second = persist(
            &state,
            session_id,
            message_uuid(1),
            CONTINUE_PROMPT,
            ORIGIN_NOTE,
        )
        .await
        .unwrap();

        assert!(first.inserted);
        assert!(!second.inserted);
        assert_eq!(first.id, second.id);
        let origin = crate::domain::sessions::repository::get_message_origin(&pool, first.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(origin.origin_kind, "system_generated");
        assert_eq!(origin.note.as_deref(), Some(ORIGIN_NOTE));
    }
}
