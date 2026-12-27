//! Session errors the transcript keeps. The live event names the saved row, so
//! a client that later reads the transcript recognizes the error it already
//! shows instead of adding it a second time.

use axum::extract::ws::Message;
use sqlx::SqlitePool;

use crate::ws_session::persistence::WsSessionPersistence;
use crate::ws_session::protocol::{SessionErrorPayload, WsSessionEvent};
use crate::ws_session::sender_registry::WsFeatureSenderRegistry;

/// Save an error in the conversation, then show it to every viewer.
#[bon::builder]
pub(in crate::ws_session) async fn save_and_broadcast_session_error(
    pool: &SqlitePool,
    feature_senders: &WsFeatureSenderRegistry,
    feature_id: i64,
    session_id: i64,
    code: &str,
    message: String,
) {
    let agent_message_id =
        WsSessionPersistence::persist_error_message_static(pool, session_id, &message, None).await;
    broadcast_saved_session_error(feature_senders, feature_id, code, message, agent_message_id)
        .await;
}

/// Show an error already written as `agent_message_id`; `None` when that write
/// failed, which leaves only the live event to tell the user.
pub(in crate::ws_session) async fn broadcast_saved_session_error(
    feature_senders: &WsFeatureSenderRegistry,
    feature_id: i64,
    code: &str,
    message: String,
    agent_message_id: Option<i64>,
) {
    let frame = session_error_frame(code, message, agent_message_id);
    feature_senders.broadcast_all(feature_id, &frame).await;
}

/// An uncorrelated session error; `agent_message_id` is the transcript row
/// holding it, if any.
pub(super) fn session_error_frame(
    code: &str,
    message: String,
    agent_message_id: Option<i64>,
) -> Message {
    let envelope = WsSessionEvent::Error(SessionErrorPayload {
        code: code.into(),
        message,
        agent_message_id,
        ..Default::default()
    })
    .envelope()
    .expect("session error should serialize");
    Message::Text(String::from(envelope).into())
}

#[cfg(test)]
pub(in crate::ws_session) mod test_support {
    use axum::extract::ws::Message;
    use sqlx::SqlitePool;
    use tokio::sync::mpsc::UnboundedReceiver;

    /// The conversation holds one error, and the only error event sent for it
    /// names that row. Returns the actions of every event sent.
    pub(in crate::ws_session) async fn assert_one_error_naming_its_row(
        pool: &SqlitePool,
        events: &mut UnboundedReceiver<Message>,
        session_id: i64,
        code: &str,
    ) -> Vec<String> {
        let saved: Vec<(i64, String)> = sqlx::query_as(
            "SELECT id, content FROM agent_messages WHERE session_id = ? AND message_type = 'error'",
        )
        .bind(session_id)
        .fetch_all(pool)
        .await
        .unwrap();
        let (mut actions, mut sent) = (Vec::new(), Vec::new());
        while let Ok(Message::Text(text)) = events.try_recv() {
            let event: serde_json::Value = serde_json::from_str(&text).unwrap();
            if event["action"] == "error" {
                sent.push(event["payload"].clone());
            }
            actions.push(event["action"].as_str().unwrap().to_owned());
        }
        assert_eq!((saved.len(), sent.len()), (1, 1), "{saved:?} {sent:?}");
        assert_eq!(sent[0]["code"], code);
        assert_eq!(sent[0]["message"], saved[0].1);
        assert_eq!(sent[0]["agent_message_id"], saved[0].0);
        actions
    }
}
