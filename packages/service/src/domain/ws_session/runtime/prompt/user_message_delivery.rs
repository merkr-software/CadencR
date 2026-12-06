//! The one canonical user-message shape: persisted, then published to
//! every viewer of the conversation.

use axum::extract::ws::Message;

use crate::domain::sessions::models::AgentMessageOrigin;
use crate::domain::sessions::user_messages::{PersistUserMessageError, PersistedUserMessage};
use crate::domain::ws_session::persistence::WsSessionPersistence;
use crate::domain::ws_session::protocol::{
    UserMessageDeliveryState, UserMessagePayload, WsEnvelope, WsSessionEvent,
};
use crate::domain::ws_session::sender_registry::WsFeatureSenderRegistry;

use super::super::WsSender;

#[derive(Debug)]
pub(crate) struct UserMessageDeliveryError {
    feature_id: i64,
}

impl UserMessageDeliveryError {
    pub fn new(feature_id: i64) -> Self {
        Self { feature_id }
    }
}

impl std::fmt::Display for UserMessageDeliveryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "canonical user-message event could not reach its owner for feature {}",
            self.feature_id
        )
    }
}

pub(crate) struct CanonicalUserMessageOutcome {
    pub message: PersistedUserMessage,
    /// The origin the message is stored with, as its event carried it.
    pub origin: Option<AgentMessageOrigin>,
    pub delivery: Result<(), UserMessageDeliveryError>,
}

/// Persist and publish one canonical user message through the shared live
/// event path. All interactive ingress points use this helper so persistence
/// and WebSocket identity cannot drift into separate implementations.
#[derive(Debug, Clone, Copy)]
pub(crate) enum CanonicalUserMessageMode {
    PersistOnly,
    RejectedPrompt,
    DispatchPrompt,
    DispatchTrackedPrompt,
}

impl CanonicalUserMessageMode {
    fn dispatch_prompt(self) -> bool {
        matches!(self, Self::DispatchPrompt | Self::DispatchTrackedPrompt)
    }

    fn delivery_state(self) -> Option<&'static str> {
        match self {
            Self::DispatchTrackedPrompt => Some("pending_agent"),
            Self::RejectedPrompt => Some("delivery_failed"),
            _ => None,
        }
    }
}

pub(crate) struct CanonicalUserMessageRequest<'a> {
    pub pool: &'a sqlx::SqlitePool,
    pub feature_senders: &'a WsFeatureSenderRegistry,
    pub owner: Option<&'a WsSender>,
    pub feature_id: i64,
    pub session_id: i64,
    pub content: &'a str,
    pub message_uuid: uuid::Uuid,
    /// Where a message the person did not write came from: stored with a new
    /// row, and carried by the published event.
    pub origin: Option<AgentMessageOrigin>,
    pub mode: CanonicalUserMessageMode,
}

pub(crate) async fn persist_and_publish_user_message(
    request: CanonicalUserMessageRequest<'_>,
) -> Result<CanonicalUserMessageOutcome, PersistUserMessageError> {
    let persistence = WsSessionPersistence::with_session_id(
        request.pool.clone(),
        request.feature_id,
        Some(request.session_id),
    );
    let message = if request.mode.dispatch_prompt() {
        persistence
            .persist_prompt_user_message(
                request.content,
                request.message_uuid,
                request.mode.delivery_state(),
                request.origin.as_ref(),
            )
            .await?
    } else {
        persistence
            .persist_user_message_with_delivery(
                request.content,
                request.message_uuid,
                request.mode.delivery_state(),
                request.origin.as_ref(),
            )
            .await?
    };
    // A retry publishes the origin its message was first stored with,
    // whatever the retrying request says.
    let origin = if message.inserted {
        request.origin
    } else {
        crate::domain::sessions::repository::get_message_origin(request.pool, message.id).await?
    };
    let delivery = publish_user_message(
        request.feature_senders,
        request.owner,
        request.feature_id,
        &message,
        origin.clone(),
        // A row stored earlier keeps its own state: one sent untracked never
        // gets a receipt, so calling it pending would leave it pending.
        message.inserted
            && matches!(
                request.mode,
                CanonicalUserMessageMode::DispatchTrackedPrompt
            ),
    )
    .await;
    Ok(CanonicalUserMessageOutcome {
        message,
        origin,
        delivery,
    })
}

/// Publish the one canonical persisted user-message shape to every viewer.
/// The owner receives the same event as passive viewers; there is no separate
/// sender-side block creation path.
pub(crate) async fn publish_user_message(
    feature_senders: &WsFeatureSenderRegistry,
    owner: Option<&WsSender>,
    feature_id: i64,
    message: &PersistedUserMessage,
    origin: Option<AgentMessageOrigin>,
    pending_agent_receipt: bool,
) -> Result<(), UserMessageDeliveryError> {
    let env = WsEnvelope::session_event(&WsSessionEvent::UserMessage(UserMessagePayload {
        message_id: message.id,
        message_uuid: message.message_uuid.clone(),
        text: message.content.clone(),
        created_at: message.created_at.clone(),
        origin,
        prompt_delivery_state: message
            .delivery_state
            .as_deref()
            .and_then(UserMessageDeliveryState::from_db)
            .or_else(|| pending_agent_receipt.then_some(UserMessageDeliveryState::PendingAgent)),
    }))
    .expect("session event payload should serialize");
    let ws_message = Message::Text(String::from(env).into());
    if let Some(owner) = owner {
        let owner_closed = feature_senders
            .send_and_mirror(feature_id, owner, ws_message)
            .await;
        if owner_closed {
            feature_senders.unregister_sender(owner).await;
            return Err(UserMessageDeliveryError::new(feature_id));
        }
        return Ok(());
    }
    feature_senders.notify_observers(feature_id, &ws_message);
    for sender in feature_senders.get_senders(feature_id).await {
        if sender.send(ws_message.clone()).is_err() {
            feature_senders.unregister_sender(&sender).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn persisted_user_message() -> PersistedUserMessage {
        PersistedUserMessage {
            id: 42,
            message_uuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c".to_string(),
            content: "hello".to_string(),
            created_at: "2026-07-12 20:00:00".to_string(),
            delivery_state: Some("pending_agent".to_string()),
            inserted: true,
        }
    }

    #[tokio::test]
    async fn canonical_user_message_reaches_owner_with_both_identities() {
        let registry = WsFeatureSenderRegistry::new();
        let (owner, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, owner.clone()).await;

        publish_user_message(
            &registry,
            Some(&owner),
            7,
            &persisted_user_message(),
            None,
            true,
        )
        .await
        .unwrap();

        let Message::Text(raw) = receiver.try_recv().unwrap() else {
            panic!("expected text envelope");
        };
        let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(json["action"], "user_message");
        assert_eq!(json["payload"]["message_id"], 42);
        assert_eq!(
            json["payload"]["message_uuid"],
            "a48cc11a-8a72-47f7-8577-d5c533d7909c"
        );
        assert_eq!(json["payload"]["prompt_delivery_state"], "pending_agent");
    }

    #[tokio::test]
    async fn canonical_user_message_reports_and_prunes_disconnected_owner() {
        let registry = WsFeatureSenderRegistry::new();
        let (owner, receiver) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, owner.clone()).await;
        drop(receiver);

        let result = publish_user_message(
            &registry,
            Some(&owner),
            7,
            &persisted_user_message(),
            None,
            false,
        )
        .await;

        assert!(result.is_err());
        assert!(registry.get_senders(7).await.is_empty());
    }

    #[tokio::test]
    async fn generated_user_message_is_broadcast_to_every_passive_viewer() {
        let registry = WsFeatureSenderRegistry::new();
        let (first, mut first_rx) = tokio::sync::mpsc::unbounded_channel();
        let (second, mut second_rx) = tokio::sync::mpsc::unbounded_channel();
        registry.register(7, first).await;
        registry.register(7, second).await;
        let origin = AgentMessageOrigin {
            origin_kind: "session_generated".to_string(),
            source_session_id: Some(9),
            source_feature_id: Some(8),
            source_project_id: Some(1),
            source_message_id: None,
            note: Some("delegated".to_string()),
            created_at: None,
        };

        publish_user_message(
            &registry,
            None,
            7,
            &persisted_user_message(),
            Some(origin),
            true,
        )
        .await
        .unwrap();

        for raw in [first_rx.try_recv().unwrap(), second_rx.try_recv().unwrap()] {
            let Message::Text(raw) = raw else {
                panic!("expected text envelope");
            };
            let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(json["payload"]["origin"]["sourceSessionId"], 9);
        }
    }
}
