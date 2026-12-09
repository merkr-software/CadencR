use crate::domain::restart_continuations::{mark_running_after_stop, TurnHandoff};
use crate::domain::sessions::message_dispatch::{self, DispatchClaim};
use crate::domain::sessions::models::AgentMessageOrigin;
use crate::domain::sessions::user_messages::{
    canonical_user_message_uuid, find_user_message, PersistUserMessageError, PersistedUserMessage,
};
use crate::domain::ws_session::protocol::{PromptSendPayload, PromptSource};
use crate::domain::ws_session::sender_registry::WsFeatureSenderRegistry;

use super::prompt_origin::prompt_origin;
use super::user_message_delivery::{
    persist_and_publish_user_message, publish_user_message, CanonicalUserMessageMode,
    CanonicalUserMessageRequest,
};
use crate::domain::ws_session::runtime::output::OutputTarget;

#[derive(Debug)]
pub(in crate::domain::ws_session) enum PromptPersistenceOutcome {
    Replay,
    Dispatch {
        message: PersistedUserMessage,
        claim_token: String,
        /// A retry of a message that was not delivered: tracked until the
        /// agent's receipt, whatever the client asked.
        retried: bool,
    },
    Dispatched(PersistedUserMessage),
}

impl PromptPersistenceOutcome {
    pub fn should_dispatch(&self) -> bool {
        matches!(self, Self::Replay | Self::Dispatch { .. })
    }

    pub fn message_id(&self) -> Option<i64> {
        match self {
            Self::Replay => None,
            Self::Dispatch { message, .. } | Self::Dispatched(message) => Some(message.id),
        }
    }

    pub fn inserted(&self) -> bool {
        matches!(
            self,
            Self::Dispatch {
                message: PersistedUserMessage { inserted: true, .. },
                ..
            } | Self::Dispatched(PersistedUserMessage { inserted: true, .. })
        )
    }

    pub fn tracked_message_uuid(&self, payload: &PromptSendPayload) -> Option<String> {
        let retried = matches!(self, Self::Dispatch { retried: true, .. });
        if !payload.track_prompt_receipt && !retried {
            return None;
        }
        match self {
            Self::Replay => payload.message_uuid.clone(),
            Self::Dispatch { message, .. } | Self::Dispatched(message) => {
                Some(message.message_uuid.clone())
            }
        }
    }

    pub fn dispatch_claim(&self) -> Option<(i64, &str)> {
        match self {
            Self::Dispatch {
                message,
                claim_token,
                ..
            } => Some((message.id, claim_token)),
            Self::Replay | Self::Dispatched(_) => None,
        }
    }
}

#[bon::builder]
pub(in crate::domain::ws_session) async fn persist_and_publish_prompt(
    pool: &sqlx::SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    sender: &impl OutputTarget,
    feature_id: i64,
    session_id: i64,
    payload: &PromptSendPayload,
    content: &str,
    internal_replay: bool,
) -> Result<PromptPersistenceOutcome, String> {
    if internal_replay {
        return Ok(PromptPersistenceOutcome::Replay);
    }
    let message_uuid = canonical_user_message_uuid(payload.message_uuid.as_deref())
        .map_err(|_| "prompt has an invalid canonical message UUID".to_string())?;
    let widget_answer = payload.source == Some(PromptSource::UiSubmission);
    let persisted = persist_and_publish_user_message(CanonicalUserMessageRequest {
        pool,
        feature_senders,
        owner: sender.recipient(),
        feature_id,
        session_id,
        content,
        message_uuid,
        origin: prompt_origin(payload),
        mode: if payload.track_prompt_receipt {
            CanonicalUserMessageMode::DispatchTrackedPrompt
        } else {
            CanonicalUserMessageMode::DispatchPrompt
        },
    })
    .await;
    let outcome = match persisted {
        Ok(outcome) => outcome,
        // Another device answered this widget first, with other values.
        Err(PersistUserMessageError::IdentityConflict { .. }) if widget_answer => {
            return republish_widget_answer()
                .pool(pool)
                .feature_senders(feature_senders)
                .sender(sender)
                .feature_id(feature_id)
                .session_id(session_id)
                .message_uuid(&message_uuid.to_string())
                .call()
                .await;
        }
        Err(error) => return Err(error.to_string()),
    };
    if let Err(error) = outcome.delivery {
        tracing::warn!(feature_id, session_id, error = %error, "canonical user-message owner disconnected");
    }
    // Every event about this message carries its origin, retries included:
    // the desktop hides a widget submission from the transcript.
    claim_dispatch()
        .pool(pool)
        .feature_senders(feature_senders)
        .sender(sender)
        .feature_id(feature_id)
        .session_id(session_id)
        .message(outcome.message)
        .maybe_origin(outcome.origin)
        .widget_answer(widget_answer)
        .call()
        .await
}

/// Claim `message` for dispatch, or say why it does not go. A widget's
/// answer already dispatched or being dispatched (another device's, or this
/// device's resent after a lost echo) reaches the agent once: it was just
/// published again, so the sender's widget locks on it, and its delivery
/// state is left to its own receipt. One stored but never claimed (a send
/// that was cut short) goes now, like any prompt.
#[bon::builder]
async fn claim_dispatch(
    pool: &sqlx::SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    sender: &impl OutputTarget,
    feature_id: i64,
    session_id: i64,
    message: PersistedUserMessage,
    origin: Option<AgentMessageOrigin>,
    widget_answer: bool,
) -> Result<PromptPersistenceOutcome, String> {
    match message_dispatch::claim(pool, message.id)
        .await
        .map_err(|error| error.to_string())?
    {
        DispatchClaim::Claimed { token } => {
            let message_id = message.id;
            let reopened = reopen_retried_delivery(
                pool,
                feature_senders,
                sender,
                feature_id,
                session_id,
                message,
                origin,
            )
            .await;
            let (message, retried) = match reopened {
                Ok(reopened) => reopened,
                Err(error) => {
                    // Release the claim, or every later retry reads "already
                    // being dispatched" until a restart.
                    if let Err(release) =
                        message_dispatch::mark_failed(pool, message_id, &token, &error).await
                    {
                        return Err(format!("{error}; the retry stays claimed: {release}"));
                    }
                    return Err(error);
                }
            };
            Ok(PromptPersistenceOutcome::Dispatch {
                message,
                claim_token: token,
                retried,
            })
        }
        DispatchClaim::Dispatched | DispatchClaim::InProgress if widget_answer => {
            Ok(PromptPersistenceOutcome::Dispatched(message))
        }
        DispatchClaim::Dispatched => {
            let message = resolve_dispatched_pending_state(
                pool,
                feature_senders,
                sender,
                feature_id,
                session_id,
                message,
                origin,
            )
            .await?;
            Ok(PromptPersistenceOutcome::Dispatched(message))
        }
        DispatchClaim::InProgress => Err(format!(
            "message {} is already being dispatched; retry with the same UUID",
            message.message_uuid
        )),
    }
}

/// The answer another device sent first for the same widget (same identity,
/// other values): published again so this device's widget locks on it, and
/// never dispatched.
#[bon::builder]
async fn republish_widget_answer(
    pool: &sqlx::SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    sender: &impl OutputTarget,
    feature_id: i64,
    session_id: i64,
    message_uuid: &str,
) -> Result<PromptPersistenceOutcome, String> {
    let message = find_user_message(pool, session_id, message_uuid)
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("message {message_uuid} is gone from session {session_id}"))?;
    let origin = crate::domain::sessions::repository::get_message_origin(pool, message.id)
        .await
        .map_err(|error| error.to_string())?;
    if let Err(error) = publish_user_message(
        feature_senders,
        sender.recipient(),
        feature_id,
        &message,
        origin,
        false,
    )
    .await
    {
        tracing::warn!(feature_id, session_id, error = %error, "widget answer owner disconnected");
    }
    Ok(PromptPersistenceOutcome::Dispatched(message))
}

/// A retry dispatches a message that read as not delivered (or unknown) again:
/// it is pending once more, and its receipt then shows it reached the agent.
async fn reopen_retried_delivery(
    pool: &sqlx::SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    sender: &impl OutputTarget,
    feature_id: i64,
    session_id: i64,
    mut message: PersistedUserMessage,
    origin: Option<AgentMessageOrigin>,
) -> Result<(PersistedUserMessage, bool), String> {
    let undelivered = matches!(
        message.delivery_state.as_deref(),
        Some("delivery_failed" | "delivery_unknown")
    );
    if message.inserted || !undelivered {
        return Ok((message, false));
    }
    crate::domain::sessions::user_messages::reopen_delivery(
        pool,
        session_id,
        &message.message_uuid,
    )
    .await
    .map_err(|error| error.to_string())?;
    message.delivery_state = Some("pending_agent".to_string());
    // As for the first publish: a closed owner socket does not stop the retry.
    if let Err(error) = publish_user_message(
        feature_senders,
        sender.recipient(),
        feature_id,
        &message,
        origin,
        true,
    )
    .await
    {
        tracing::warn!(feature_id, session_id, error = %error, "retried user-message owner disconnected");
    }
    Ok((message, true))
}

async fn resolve_dispatched_pending_state(
    pool: &sqlx::SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    sender: &impl OutputTarget,
    feature_id: i64,
    session_id: i64,
    mut message: PersistedUserMessage,
    origin: Option<AgentMessageOrigin>,
) -> Result<PersistedUserMessage, String> {
    if message.delivery_state.as_deref() != Some("pending_agent") {
        return Ok(message);
    }
    let transitioned = crate::domain::sessions::user_messages::update_delivery_state(
        pool,
        session_id,
        &message.message_uuid,
        "delivery_unknown",
    )
    .await
    .map_err(|error| error.to_string())?;
    if !transitioned {
        return Err(format!(
            "message {} no longer has a pending delivery state",
            message.message_uuid
        ));
    }
    message.delivery_state = sqlx::query_scalar(
        "SELECT delivery_state FROM agent_messages WHERE session_id = ? AND message_uuid = ?",
    )
    .bind(session_id)
    .bind(&message.message_uuid)
    .fetch_one(pool)
    .await
    .map_err(|error| error.to_string())?;
    publish_user_message(
        feature_senders,
        sender.recipient(),
        feature_id,
        &message,
        origin,
        true,
    )
    .await
    .map_err(|error| error.to_string())?;
    Ok(message)
}

pub(crate) async fn mark_agent_running(
    write_pool: &sqlx::SqlitePool,
    session_status_tx: &crate::domain::session_status::SessionStatusBroadcaster,
    feature_senders: &WsFeatureSenderRegistry,
    active_turns: &super::super::ActiveTurnRegistry,
    owner: &super::super::SdkSessions,
    db_session_id: i64,
    feature_id: i64,
) {
    record_agent_running(
        write_pool,
        feature_senders,
        active_turns,
        owner,
        db_session_id,
        feature_id,
    )
    .await;
    session_status_tx.broadcast_running(db_session_id, feature_id);
}

/// What `mark_agent_running` records, without announcing "working": the
/// turn's owner and the running mark its reader relies on.
pub(crate) async fn record_agent_running(
    write_pool: &sqlx::SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    active_turns: &super::super::ActiveTurnRegistry,
    owner: &super::super::SdkSessions,
    db_session_id: i64,
    feature_id: i64,
) {
    // The owner pointer lets a remote device answer a gate against this turn.
    active_turns.begin_turn(db_session_id, owner).await;
    // The reader reads this status to tell a crash from a deliberate close;
    // without it an unexpected stop would end the turn silently.
    let running = mark_running_after_stop(write_pool, db_session_id, TurnHandoff::Prompt).await;
    let what = "that the agent is working";
    super::super::helpers::report_if_unsaved(
        feature_senders,
        feature_id,
        db_session_id,
        what,
        running,
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::ws::Message;

    #[tokio::test]
    async fn repeated_prompt_uuid_has_one_insert_and_one_dispatch_winner() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (7, 1, 'f', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let session_id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, runtime_provider, model)
             VALUES (7, 'session', 'paused', 'codex', 'gpt-5.4') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let registry = WsFeatureSenderRegistry::new();
        let (sender, _receiver) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, sender.clone()).await;
        let message_uuid = uuid::Uuid::new_v4().to_string();
        let payload = PromptSendPayload {
            session_id: session_id.to_string(),
            text: "hello".to_string(),
            profile: None,
            claude_profile: None,
            images: Vec::new(),
            attachments: Vec::new(),
            use_worktree: None,
            new_project_branch: None,
            new_worktree: None,
            track_prompt_receipt: true,
            message_uuid: Some(message_uuid.clone()),
            source: None,
        };

        let first = persist_and_publish_prompt()
            .pool(&pool)
            .feature_senders(&registry)
            .sender(&sender)
            .feature_id(7)
            .session_id(session_id)
            .payload(&payload)
            .content("hello")
            .internal_replay(false)
            .call()
            .await
            .unwrap();
        let in_progress = persist_and_publish_prompt()
            .pool(&pool)
            .feature_senders(&registry)
            .sender(&sender)
            .feature_id(7)
            .session_id(session_id)
            .payload(&payload)
            .content("hello")
            .internal_replay(false)
            .call()
            .await
            .unwrap_err();

        assert!(first.should_dispatch());
        assert!(in_progress.contains("already being dispatched"));
        let (message_id, claim_token) = first.dispatch_claim().unwrap();
        crate::domain::sessions::message_dispatch::mark_succeeded(&pool, message_id, claim_token)
            .await
            .unwrap();
        let retry = persist_and_publish_prompt()
            .pool(&pool)
            .feature_senders(&registry)
            .sender(&sender)
            .feature_id(7)
            .session_id(session_id)
            .payload(&payload)
            .content("hello")
            .internal_replay(false)
            .call()
            .await
            .unwrap();
        assert!(!retry.should_dispatch());
        assert_eq!(first.message_id(), retry.message_id());
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND message_uuid = ?",
        )
        .bind(session_id)
        .bind(message_uuid)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(count, 1);
        // The usage counter follows the insert winner, not the deliveries.
        let sent = crate::domain::usage_stats::repository::list_recent(&pool, 1)
            .await
            .unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(
            (sent[0].model_id.as_str(), sent[0].user_messages),
            ("gpt-5.4", 1)
        );
    }

    /// Another device answering the same widget (same identity), or this one
    /// resending after a lost echo: the first answer reaches the agent once,
    /// is published again to the sender, and keeps its pending receipt.
    #[tokio::test]
    async fn a_widget_answer_reaches_the_agent_once() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (7, 1, 'f', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (3, 7, 'session', 'paused');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let registry = WsFeatureSenderRegistry::new();
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, sender.clone()).await;
        let answer = |text: &str| PromptSendPayload {
            session_id: "3".to_string(),
            text: text.to_string(),
            profile: None,
            claude_profile: None,
            images: Vec::new(),
            attachments: Vec::new(),
            use_worktree: None,
            new_project_branch: None,
            new_worktree: None,
            track_prompt_receipt: true,
            message_uuid: Some("488bdee5-2a73-83c3-a03b-72ffc3c5e655".to_string()),
            source: Some(PromptSource::UiSubmission),
        };
        let send = |payload: PromptSendPayload| {
            let (pool, registry, sender) = (pool.clone(), registry.clone(), sender.clone());
            async move {
                persist_and_publish_prompt()
                    .pool(&pool)
                    .feature_senders(&registry)
                    .sender(&sender)
                    .feature_id(7)
                    .session_id(3)
                    .payload(&payload)
                    .content(&payload.text)
                    .internal_replay(false)
                    .call()
                    .await
            }
        };

        let first = send(answer("postgres")).await.unwrap();
        assert!(first.should_dispatch());
        while receiver.try_recv().is_ok() {}

        // Same values while the first is still being dispatched, then other values.
        for text in ["postgres", "sqlite"] {
            let again = send(answer(text)).await.unwrap();
            assert!(!again.should_dispatch(), "{text} is not dispatched again");
            assert_eq!(again.message_id(), first.message_id());
            let Message::Text(published) = receiver.try_recv().unwrap() else {
                panic!("expected the stored answer to be published again");
            };
            assert!(published.contains(r#""text":"postgres""#), "{published}");
        }
        let (message_id, token) = first.dispatch_claim().unwrap();
        message_dispatch::mark_succeeded(&pool, message_id, token)
            .await
            .unwrap();
        assert!(!send(answer("postgres")).await.unwrap().should_dispatch());
        let state: Option<String> =
            sqlx::query_scalar("SELECT delivery_state FROM agent_messages WHERE id = ?")
                .bind(message_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(state.as_deref(), Some("pending_agent"));

        // A typed prompt reusing an identity with other content is still refused.
        let typed = PromptSendPayload {
            source: None,
            ..answer("typed")
        };
        let refused = send(typed).await.unwrap_err();
        assert!(refused.contains("different content"), "{refused}");

        // An answer stored but never claimed (its send was cut short) goes now.
        sqlx::query(
            "UPDATE agent_message_dispatches SET status = 'pending', claim_token = NULL
             WHERE message_id = ?",
        )
        .bind(message_id)
        .execute(&pool)
        .await
        .unwrap();
        assert!(send(answer("postgres")).await.unwrap().should_dispatch());
    }

    #[tokio::test]
    async fn legacy_prompt_without_uuid_gets_identity_from_canonical_event() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (7, 1, 'f', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let session_id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (7, 'session', 'paused') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let registry = WsFeatureSenderRegistry::new();
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, sender.clone()).await;
        let payload = PromptSendPayload {
            session_id: session_id.to_string(),
            text: "legacy hello".to_string(),
            profile: None,
            claude_profile: None,
            images: Vec::new(),
            attachments: Vec::new(),
            use_worktree: None,
            new_project_branch: None,
            new_worktree: None,
            track_prompt_receipt: false,
            message_uuid: None,
            source: None,
        };

        let outcome = persist_and_publish_prompt()
            .pool(&pool)
            .feature_senders(&registry)
            .sender(&sender)
            .feature_id(7)
            .session_id(session_id)
            .payload(&payload)
            .content("legacy hello")
            .internal_replay(false)
            .call()
            .await
            .unwrap();

        assert!(outcome.should_dispatch());
        let Message::Text(raw) = receiver.try_recv().unwrap() else {
            panic!("expected canonical user-message event");
        };
        let event: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let event_uuid = event["payload"]["message_uuid"].as_str().unwrap();
        assert!(uuid::Uuid::parse_str(event_uuid).is_ok());
        assert!(event["payload"]["prompt_delivery_state"].is_null());
        let (stored_uuid, delivery_state): (String, Option<String>) =
            sqlx::query_as("SELECT message_uuid, delivery_state FROM agent_messages WHERE id = ?")
                .bind(outcome.message_id().unwrap())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(stored_uuid, event_uuid);
        assert_eq!(delivery_state, None);
        // A typed prompt is the person's own: no origin, stored or published.
        assert!(event["payload"].get("origin").is_none());
        let origins: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_message_origins")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(origins, 0);
    }

    async fn persist_prompt(
        pool: &sqlx::SqlitePool,
        registry: &WsFeatureSenderRegistry,
        sender: &tokio::sync::mpsc::UnboundedSender<Message>,
        payload: &PromptSendPayload,
    ) -> Result<PromptPersistenceOutcome, String> {
        persist_and_publish_prompt()
            .pool(pool)
            .feature_senders(registry)
            .sender(sender)
            .feature_id(7)
            .session_id(payload.session_id.parse().unwrap())
            .payload(payload)
            .content(&payload.text)
            .internal_replay(false)
            .call()
            .await
    }

    fn published_origin(
        receiver: &mut tokio::sync::mpsc::UnboundedReceiver<Message>,
    ) -> serde_json::Value {
        let Message::Text(raw) = receiver.try_recv().unwrap() else {
            panic!("expected canonical user-message event");
        };
        let event: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(event["action"], "user_message");
        event["payload"]["origin"].clone()
    }

    /// A widget submission reaches the agent like any prompt but is stored
    /// and published as Cadencr-generated, once, retries included, and the
    /// reloaded transcript keeps that origin.
    #[tokio::test]
    async fn a_ui_submission_is_stored_and_published_as_generated() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status, type)
             VALUES (7, 1, 'f', 'active', 'ws-session')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let session_id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, runtime_provider, model)
             VALUES (7, 'session', 'paused', 'codex', 'gpt-5.4') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let registry = WsFeatureSenderRegistry::new();
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, sender.clone()).await;
        let message_uuid = uuid::Uuid::new_v4().to_string();
        let payload: PromptSendPayload = serde_json::from_value(serde_json::json!({
            "session_id": session_id.to_string(),
            "text": "{\"engine\":\"sqlite\"}",
            "message_uuid": message_uuid,
            "track_prompt_receipt": true,
            "source": "ui_submission",
        }))
        .unwrap();
        let expected =
            serde_json::json!({ "originKind": "system_generated", "note": "ui_submission" });
        let matches = |origin: &serde_json::Value| {
            origin["originKind"] == expected["originKind"] && origin["note"] == expected["note"]
        };

        let first = persist_prompt(&pool, &registry, &sender, &payload)
            .await
            .unwrap();
        assert!(first.should_dispatch() && first.inserted());
        assert!(matches(&published_origin(&mut receiver)), "first publish");
        // The dispatch failed: a retry with the same UUID reopens the message.
        let (message_id, claim_token) = first.dispatch_claim().unwrap();
        message_dispatch::mark_failed(&pool, message_id, claim_token, "spawn failed")
            .await
            .unwrap();
        crate::domain::sessions::user_messages::update_delivery_state(
            &pool,
            session_id,
            &message_uuid,
            "delivery_failed",
        )
        .await
        .unwrap();
        // Even a retry that no longer says where it came from keeps the
        // origin the message was stored with.
        let mut retried = payload.clone();
        retried.source = None;
        let retry = persist_prompt(&pool, &registry, &sender, &retried)
            .await
            .unwrap();
        assert!(retry.should_dispatch() && !retry.inserted());
        assert_eq!(retry.message_id(), Some(message_id));
        assert!(matches(&published_origin(&mut receiver)), "retry publish");
        assert!(
            matches(&published_origin(&mut receiver)),
            "reopened publish"
        );

        let origins: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT origin_kind, note FROM agent_message_origins WHERE message_id = ?",
        )
        .bind(message_id)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            origins,
            vec![(
                "system_generated".to_string(),
                Some(super::super::prompt_origin::UI_SUBMISSION_NOTE.to_string())
            )]
        );
        // Not a prompt the person wrote: the usage counter leaves it out.
        let counted = crate::domain::usage_stats::repository::list_recent(&pool, 1)
            .await
            .unwrap();
        assert!(
            counted.iter().all(|row| row.user_messages == 0),
            "{counted:?}"
        );
        let state = crate::domain::sessions::repository::get_feature_agent_state(
            &pool, 7, None, None, None, None,
        )
        .await
        .unwrap();
        let block = &state.sessions[0].blocks[0];
        assert_eq!(block.type_, "user_message");
        let origin = block.origin.as_ref().expect("reloaded origin");
        assert_eq!(origin.origin_kind, "system_generated");
        assert_eq!(origin.note.as_deref(), Some("ui_submission"));
    }

    /// A prompt starts a new turn: a restart during it resumes it, whatever
    /// the user stopped before.
    #[tokio::test]
    async fn a_new_turn_forgets_the_users_last_stop() {
        let app_state =
            crate::domain::ws_session::handler::tests::support::make_test_app_state().await;
        let id = 4401;
        crate::domain::ws_session::handler::tests::support::insert_running_session(
            &app_state, id, 1,
        )
        .await;
        crate::domain::restart_continuations::record_user_stop(
            &app_state.write_pool,
            id,
            chrono::Utc::now(),
        )
        .await
        .unwrap();

        mark_agent_running(
            &app_state.write_pool,
            &app_state.session_status_tx,
            &app_state.ws_feature_senders,
            &app_state.active_turns,
            &super::super::super::state::new_sdk_sessions(),
            id,
            1,
        )
        .await;

        let stops: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM agent_user_stops WHERE session_id = ?")
                .bind(id)
                .fetch_one(&app_state.write_pool)
                .await
                .unwrap();
        assert_eq!(stops, 0);
    }
}
