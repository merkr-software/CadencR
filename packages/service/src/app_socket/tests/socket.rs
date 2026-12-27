//! The socket itself: command lanes and what a closed one releases.

use super::super::*;
use tokio::sync::mpsc;

#[test]
fn app_subscriptions_never_hold_a_control_back() {
    for (domain, action, expected) in [
        ("app", "interrupt", Lane::Neutral),
        ("app", "subscribe.git_status", Lane::Neutral),
        ("session", "interrupt", Lane::Control),
    ] {
        let wire = serde_json::json!({"id":"request","ref":"original","domain":domain,"action":action,"payload":{"a":1}});
        let (lane, envelope) = AppSocket::decode(&wire.to_string()).unwrap();
        assert_eq!(lane, expected, "{domain}.{action}");
        assert_eq!(serde_json::to_value(envelope).unwrap(), wire);
    }
}

#[tokio::test]
async fn detaching_watchers_retains_the_viewer_until_the_final_drain() {
    let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
    let state = AppState::with_pool(pool);
    let (sender, _receiver) = mpsc::unbounded_channel();
    state
        .conversations
        .ws_feature_senders
        .register(1, sender.clone())
        .await;
    let root = tempfile::tempdir().unwrap();
    state
        .editor
        .watchers
        .subscribe(&sender, root.path().canonicalize().unwrap(), Some(1))
        .await
        .unwrap();

    let host = AppSocket {
        state,
        source: FeatureSource::Desktop,
    };
    host.detach_read_only_watchers(&sender).await;
    assert_eq!(host.state.editor.watchers.counts().await, (0, 0));
    assert_eq!(
        host.state
            .conversations
            .ws_feature_senders
            .get_senders(1)
            .await
            .len(),
        1
    );
    host.detach_viewer(&sender).await;
    assert!(host
        .state
        .conversations
        .ws_feature_senders
        .get_senders(1)
        .await
        .is_empty());
}
