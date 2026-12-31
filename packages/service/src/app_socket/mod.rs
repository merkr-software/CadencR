//! The `/ws` socket, which a client opens for the whole app and for each open
//! conversation: its upgrade, the revocation of a remote device, and who answers
//! each command. Conversations answer theirs; the `app` subscriptions, which
//! relay events of every domain, are here.

mod events;
mod file_watcher;
mod forge;
mod notifications;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::response::Response;
use futures::future::BoxFuture;
use tracing::debug;

use crate::app_state::AppState;
use crate::domain::telemetry::{self, FeatureSource};
use crate::domain::ws_session::handler::transport::{self, Lane, SessionHost};
use crate::domain::ws_session::handler::{command_lane, leave, run_command, WsSender};
use crate::domain::ws_session::protocol::{SessionErrorPayload, WsEnvelope, WsSessionEvent};
use crate::shared::discard::IgnoreClosed;
use crate::shared::ws_upgrade::WsClient;

/// The domain of the subscriptions this module answers.
const APP_DOMAIN: &str = "app";

struct AppSocket {
    state: AppState,
    /// Whose features this socket's commands use.
    source: FeatureSource,
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    client: WsClient,
    State(state): State<AppState>,
) -> Response {
    let ws = client.protocols(ws);
    match client.device_id() {
        Some(device_id) => {
            record_remote_connect(&state, device_id);
            ws.on_upgrade(move |socket| handle_remote_connection(socket, state, device_id))
        }
        None => {
            ws.on_upgrade(move |socket| handle_connection(socket, state, FeatureSource::Desktop))
        }
    }
}

/// Wrap the normal connection loop so that revoking the device cancels the
/// session immediately. Cancellation drops `handle_connection`, which drops the
/// socket; the live-session guard deregisters on scope exit.
async fn handle_remote_connection(socket: WebSocket, state: AppState, device_id: i64) {
    let (guard, arrives) = state.mesh.remote.live().register(device_id);
    if arrives {
        announce_remote_device(&state, device_id);
    }
    tokio::select! {
        _ = handle_connection(socket, state, FeatureSource::Remote) => {}
        _ = guard.token.cancelled() => {
            debug!(device_id, "remote session force-closed (device revoked)");
        }
    }
}

/// Tell the host UI which device arrived, without holding its socket back for
/// the name. `send` errors only when no host client is subscribed, which is
/// fine: nobody to tell.
fn announce_remote_device(state: &AppState, device_id: i64) {
    let pool = state.read_pool.clone();
    let events = state.mesh.remote_events_tx.clone();
    tokio::spawn(async move {
        let label = match crate::domain::remote::repo::device_identity(&pool, device_id).await {
            Ok(identity) => identity.and_then(|(_, label)| label),
            Err(error) => {
                // The arrival still matters without its name.
                tracing::warn!(device_id, %error, "failed to read the remote device's name");
                None
            }
        };
        events
            .send(crate::domain::remote::models::RemoteConnectedEvent { device_id, label })
            .ignore_closed();
    });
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
    transport::run(socket, AppSocket { state, source }).await;
}

fn error_frame(payload: SessionErrorPayload) -> Message {
    let envelope = WsSessionEvent::Error(payload)
        .envelope()
        .expect("session event payload should serialize");
    Message::Text(String::from(envelope).into())
}

impl SessionHost for AppSocket {
    type Envelope = WsEnvelope;

    fn decode(text: &str) -> Result<(Lane, WsEnvelope), Message> {
        let envelope = WsEnvelope::decode(text).map_err(|error| {
            error_frame(SessionErrorPayload {
                code: "PARSE_ERROR".into(),
                message: format!("Invalid envelope: {error}"),
                ..Default::default()
            })
        })?;
        let lane = if envelope.domain == APP_DOMAIN {
            Lane::Neutral
        } else {
            command_lane(&envelope)
        };
        Ok((lane, envelope))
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
            if envelope.domain == APP_DOMAIN {
                events::handle_app_action(envelope, &sender, state).await;
            } else {
                run_command(envelope, &sender, &state.conversations_context()).await;
            }
        })
    }

    async fn detach_read_only_watchers(&self, sender: &WsSender) {
        self.state.git.git_watcher.unsubscribe_sender(sender).await;
        self.state.editor.watchers.unsubscribe_sender(sender).await;
    }

    async fn detach_viewer(&self, sender: &WsSender) {
        self.detach_read_only_watchers(sender).await;
        leave(sender, &self.state.conversations_context()).await;
    }
}
