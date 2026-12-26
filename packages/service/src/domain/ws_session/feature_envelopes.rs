//! What a conversation's viewers are told when it is renamed or relabelled.

use crate::shared::discard::IgnoreClosed;
use axum::extract::ws::Message;

use crate::domain::workflow::worktree::WsSender;
use crate::domain::ws_session::protocol::*;

fn to_value<T: serde::Serialize>(value: T) -> serde_json::Value {
    serde_json::to_value(value).expect("payload must serialize")
}

/// Send a `feature.updated` envelope over the given WebSocket sender.
pub fn send_feature_updated_envelope(sender: &WsSender, feature_id: i64, changed: &[&str]) {
    let payload = FeatureUpdatedPayload {
        feature_id,
        changed: changed.iter().map(|s| s.to_string()).collect(),
    };
    let envelope = WsEnvelope::new("feature", "updated", to_value(payload));
    sender
        .send(Message::Text(String::from(envelope).into()))
        .ignore_closed();
}

/// Send a `session.feature.renamed` envelope over the given WebSocket sender.
pub fn send_feature_renamed_envelope(sender: &WsSender, feature_id: i64, title: &str) {
    let payload = FeatureRenamedPayload {
        feature_id,
        title: title.to_string(),
    };
    let envelope = WsSessionEvent::FeatureRenamed(payload)
        .envelope()
        .expect("session event payload should serialize");
    sender
        .send(Message::Text(String::from(envelope).into()))
        .ignore_closed();
}
