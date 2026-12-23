//! Upgrade, remote revocation and host bindings for the session WebSocket.

use std::sync::{Arc, LazyLock};

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::Extension;
use cadencr_session_transport_api::{Lane, SessionHost, SessionTransport};
use futures::future::BoxFuture;
use tracing::debug;

use crate::api::middleware::authenticate_ws;
use crate::app_state::AppState;
use crate::domain::telemetry::{self, FeatureSource};
use crate::domain::ws_session::protocol::{
    canonical_session_command_action, SessionErrorPayload, WsEnvelope,
    WsSessionCommandAction as Command, WsSessionEvent,
};
use crate::remote::RemoteContext;
use crate::shared::discard::IgnoreClosed;

use super::dispatch::dispatch_envelope;
use super::types::{new_sdk_sessions, WsSender};

pub struct SessionSocket {
    state: AppState,
    /// Whose features this socket's commands use.
    source: FeatureSource,
}

#[linkme::distributed_slice]
pub static TRANSPORTS: [&'static dyn SessionTransport<SessionSocket>];

fn transport() -> &'static dyn SessionTransport<SessionSocket> {
    static TRANSPORT: LazyLock<&'static dyn SessionTransport<SessionSocket>> =
        LazyLock::new(|| match &TRANSPORTS[..] {
            [transport] => *transport,
            _ => panic!("link exactly one session transport through cadencr_service"),
        });
    *TRANSPORT
}

pub(crate) fn let_controls_through() {
    transport().let_controls_through();
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    // Present only on the remote listener; its absence means loopback.
    remote: Option<Extension<RemoteContext>>,
) -> Response {
    let (selected_proto, device_id) =
        match authenticate_ws(&headers, &state, remote.as_ref().map(|e| &e.0)).await {
            Ok(resolved) => resolved,
            Err(resp) => return resp,
        };
    let ws = ws.protocols(selected_proto);
    match device_id {
        Some(device_id) => {
            record_remote_connect(&state, device_id);
            ws.on_upgrade(move |socket| handle_remote_connection(socket, state, device_id))
                .into_response()
        }
        None => ws
            .on_upgrade(move |socket| handle_connection(socket, state, FeatureSource::Desktop))
            .into_response(),
    }
}

/// Wrap the normal connection loop so that revoking the device cancels the
/// session immediately. Cancellation drops `handle_connection`, which drops the
/// socket; the live-session guard deregisters on scope exit.
async fn handle_remote_connection(socket: WebSocket, state: AppState, device_id: i64) {
    let (guard, first_connection) = state.remote.live().register(device_id);
    if first_connection {
        // One toast per device-connection: only the device's first live socket
        // emits (the registry deduped the rest). `send` errors only when no host
        // client is subscribed, which is fine — nothing to notify.
        state
            .remote_events_tx
            .send(crate::domain::remote::models::RemoteConnectedEvent { device_id })
            .ignore_closed();
    }
    tokio::select! {
        _ = handle_connection(socket, state, FeatureSource::Remote) => {}
        _ = guard.token.cancelled() => {
            debug!(device_id, "remote session force-closed (device revoked)");
        }
    }
}

/// Best-effort: stamp `last_seen` and write a `connect` audit entry without
/// blocking the upgrade.
fn record_remote_connect(state: &AppState, device_id: i64) {
    let pool = state.write_pool.clone();
    tokio::spawn(async move {
        // Nobody waits on these writes; a failure only leaves the device
        // list or the audit trail, which the log must still show.
        if let Err(error) = crate::domain::remote::repo::touch_last_seen(&pool, device_id).await {
            tracing::warn!(device_id, %error, "failed to record remote device last_seen");
        }
        if let Err(error) =
            crate::domain::remote::repo::record_audit(&pool, "connect", Some(device_id), None).await
        {
            tracing::warn!(device_id, %error, "failed to record remote connect audit event");
        }
    });
}

async fn handle_connection(socket: WebSocket, state: AppState, source: FeatureSource) {
    transport()
        .run(socket, SessionSocket { state, source })
        .await;
}

fn classify(envelope: &WsEnvelope) -> Lane {
    match envelope.domain.as_str() {
        "commands" => Lane::ConcurrentRead,
        "app" => Lane::Neutral,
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

fn error_frame(payload: SessionErrorPayload) -> Message {
    let envelope = WsEnvelope::session_event(&WsSessionEvent::Error(payload))
        .expect("session event payload should serialize");
    Message::Text(String::from(envelope).into())
}

impl SessionHost for SessionSocket {
    type Envelope = WsEnvelope;

    fn decode(text: &str) -> Result<(Lane, WsEnvelope), Message> {
        let envelope = WsEnvelope::decode(text).map_err(|error| {
            error_frame(SessionErrorPayload {
                code: "PARSE_ERROR".into(),
                message: format!("Invalid envelope: {error}"),
                ..Default::default()
            })
        })?;
        Ok((classify(&envelope), envelope))
    }

    fn rate_limit_error(retry_after_ms: u64) -> Message {
        error_frame(SessionErrorPayload {
            code: "RATE_LIMITED".into(),
            message: "WebSocket message rate exceeded".into(),
            retry_after_ms: Some(retry_after_ms),
            ..Default::default()
        })
    }

    fn run_envelope(
        self: Arc<Self>,
        envelope: WsEnvelope,
        sender: WsSender,
    ) -> BoxFuture<'static, ()> {
        Box::pin(async move {
            telemetry::command_used(&envelope, self.source);
            let state = &self.state;
            let touched_session =
                dispatch_envelope(envelope, &sender, &new_sdk_sessions(), state).await;
            if let Some(id) = touched_session {
                state
                    .session_runtimes
                    .prune_session(id, &state.ws_feature_senders)
                    .await;
            }
        })
    }

    async fn detach_read_only_watchers(&self, sender: &WsSender) {
        self.state.git_watcher.unsubscribe_sender(sender).await;
        self.state.editor_watchers.unsubscribe_sender(sender).await;
    }

    async fn detach_viewer(&self, sender: &WsSender) {
        self.detach_read_only_watchers(sender).await;
        self.state
            .ws_feature_senders
            .unregister_sender(sender)
            .await;
        self.state
            .session_runtimes
            .prune_unobserved(&self.state.ws_feature_senders)
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    #[test]
    fn session_commands_keep_their_lane_after_decoding() {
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
            ("app", &["interrupt", "subscribe.git_status"], Lane::Neutral),
            ("commands", &["get"], Lane::ConcurrentRead),
            ("other", &["interrupt"], Lane::Ordered),
        ] {
            for action in actions {
                let wire = serde_json::json!({"id":"request","ref":"original","domain":domain,"action":action,"payload":{"a":1}});
                let (lane, envelope) = SessionSocket::decode(&wire.to_string()).unwrap();
                assert_eq!(lane, expected, "{domain}.{action}");
                assert_eq!(serde_json::to_value(envelope).unwrap(), wire);
            }
        }
    }

    #[tokio::test]
    async fn detaching_watchers_retains_the_viewer_until_the_final_drain() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let state = AppState::with_pool(pool);
        let (sender, _receiver) = mpsc::unbounded_channel();
        state.ws_feature_senders.register(1, sender.clone()).await;
        let root = tempfile::tempdir().unwrap();
        state
            .editor_watchers
            .subscribe(&sender, root.path().canonicalize().unwrap(), Some(1))
            .await
            .unwrap();

        let host = SessionSocket {
            state,
            source: FeatureSource::Desktop,
        };
        host.detach_read_only_watchers(&sender).await;
        assert_eq!(host.state.editor_watchers.counts().await, (0, 0));
        assert_eq!(host.state.ws_feature_senders.get_senders(1).await.len(), 1);
        host.detach_viewer(&sender).await;
        assert!(host
            .state
            .ws_feature_senders
            .get_senders(1)
            .await
            .is_empty());
    }
}
