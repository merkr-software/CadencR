use crate::shared::discard::IgnoreClosed;
use axum::extract::ws::Message;
use tracing::{debug, warn};

use super::super::protocol::WsEnvelope;
use super::WsSender;
use crate::app_state::AppState;
use crate::domain::git::watcher::status_error_payload;

/// Handle `app` domain actions (cross-feature, app-level concerns).
pub(super) async fn handle_app_action(
    envelope: WsEnvelope,
    sender: &WsSender,
    app_state: &AppState,
) {
    match envelope.action.as_str() {
        "subscribe.session_status" => {
            handle_subscribe_session_status(envelope, sender, app_state).await
        }
        "subscribe.feature_events" => handle_subscribe_feature_events(sender, app_state),
        "subscribe.schedule_events" => handle_subscribe_schedule_events(sender, app_state),
        "subscribe.settings_events" => {
            super::app_notifications::subscribe_settings_events(sender, app_state)
        }
        "subscribe.theme_events" => handle_subscribe_theme_events(sender, app_state),
        "subscribe.plugin_tab_events" => forward_app_events(
            sender,
            app_state.plugin_tab_events_tx.subscribe(),
            "plugin_tab_changed",
            OnLag::ResendBare,
        ),
        "subscribe.prompt_queue_events" => forward_app_events(
            sender,
            app_state.prompt_queue_events_tx.subscribe(),
            "prompt_queue_changed",
            OnLag::ResendBare,
        ),
        // A bare ping after a lag: the client lists every conversation's asks again.
        "subscribe.ui_ask_events" => forward_app_events(
            sender,
            app_state.ui_asks.subscribe(),
            "ui_asks_changed",
            OnLag::ResendBare,
        ),
        "subscribe.custom_action_events" => forward_app_events(
            sender,
            app_state.custom_action_events_tx.subscribe(),
            "custom_action_event",
            OnLag::ResendBare,
        ),
        "subscribe.alacritty_config_events" => {
            handle_subscribe_alacritty_config_events(sender, app_state).await
        }
        "subscribe.forge_status" => {
            super::app_forge::subscribe_forge_status(envelope, sender, app_state).await
        }
        "forge_visibility" => {
            super::app_forge::update_forge_visibility(envelope, sender, app_state).await
        }
        "subscribe.agent_archived_events" => {
            super::app_notifications::subscribe_agent_archived_events(sender, app_state)
        }
        "subscribe.archive_cleanup_events" => {
            super::app_notifications::subscribe_archive_cleanup_events(sender, app_state)
        }
        "subscribe.remote_events" => {
            super::app_notifications::subscribe_remote_events(sender, app_state)
        }
        "subscribe.mesh_events" => {
            super::app_notifications::subscribe_mesh_events(sender, app_state)
        }
        "subscribe.provider_update_events" => {
            super::app_notifications::subscribe_provider_update_events(sender, app_state)
        }
        "subscribe.restart_continuation_events" => {
            super::app_notifications::subscribe_restart_continuation_events(sender)
        }
        "subscribe.storage_maintenance_events" => {
            super::app_notifications::subscribe_storage_maintenance(sender, app_state)
        }
        "subscribe.file_watcher" => {
            super::app_file_watcher::subscribe_file_watcher(envelope, sender, app_state).await
        }
        "subscribe.git_status" => handle_subscribe_git_status(envelope, sender, app_state).await,
        "unsubscribe.git_status" => {
            handle_unsubscribe_git_status(envelope, sender, app_state).await
        }
        unknown => {
            debug!(action = %unknown, "unknown app action, ignoring");
        }
    }
}

/// Subscribe the client to real-time `git.status` envelopes for a feature's
/// worktree. The initial reply reports the computation and watcher setup
/// independently. The watcher then pushes updates when the worktree changes.
async fn handle_subscribe_git_status(
    envelope: WsEnvelope,
    sender: &WsSender,
    app_state: &AppState,
) {
    let feature_id = match envelope.payload.get("feature_id").and_then(|v| v.as_i64()) {
        Some(id) => id,
        None => {
            super::send_error(sender, &envelope.id, "BAD_REQUEST", "missing feature_id");
            return;
        }
    };

    // Git can hang on one repository (network filesystem, locked index): the
    // subscription runs beside this socket's ordered lane so it never holds up
    // the commands after it, other features' subscriptions included.
    let reply = sender.clone();
    app_state.git_watcher.subscribe_in_background(
        app_state,
        feature_id,
        sender.clone(),
        move |result| {
            let (action, mut payload) = match result.status {
                Ok(snapshot) => (
                    "status",
                    serde_json::to_value(snapshot).expect("Git status serializes"),
                ),
                Err(error) => {
                    warn!(%error, feature_id, "initial Git status failed");
                    ("status_error", status_error_payload(feature_id, &error))
                }
            };
            if let Some(watcher) = result.watcher {
                // Only an attempted setup can replace the last watcher outcome.
                payload["watcher_error"] = match watcher {
                    Ok(()) => serde_json::Value::Null,
                    Err(error) => {
                        warn!(%error, feature_id, "failed to install Git watcher");
                        serde_json::Value::String(error.to_string())
                    }
                };
            }
            let env = WsEnvelope::reply(&envelope.id, "git", action, payload);
            reply
                .send(Message::Text(String::from(env).into()))
                .ignore_closed();
        },
    );
}

/// Drop one feature's `git.status` subscription on this connection.
async fn handle_unsubscribe_git_status(
    envelope: WsEnvelope,
    sender: &WsSender,
    app_state: &AppState,
) {
    let feature_id = envelope.payload.get("feature_id").and_then(|v| v.as_i64());
    let Some(feature_id) = feature_id else {
        super::send_error(sender, &envelope.id, "BAD_REQUEST", "missing feature_id");
        return;
    };
    // Drop only the (feature_id, sender) pair — multiple WS sessions may
    // watch the same feature_id, and a global `unsubscribe(feature_id)`
    // would kick all of them.
    app_state
        .git_watcher
        .unsubscribe_one(feature_id, sender)
        .await;
}

fn session_status_snapshot(
    broadcaster: &crate::domain::session_status::SessionStatusBroadcaster,
) -> serde_json::Value {
    serde_json::to_value(broadcaster.snapshot()).expect("status snapshot serializes")
}

/// Subscribe the client to real-time per-session status updates.
/// Sends an initial snapshot keyed by `session_id`, then streams
/// incremental [`SessionStatusEvent`]s.
///
/// Every envelope carries a monotonic `seq` and the server `epoch` (stamped by
/// `SessionStatusBroadcaster`). A snapshot is read from the same live book as
/// the events, under the same lock, and carries its seq: the frontend drops
/// any update it already folded in and resets on a new epoch.
async fn handle_subscribe_session_status(
    envelope: WsEnvelope,
    sender: &WsSender,
    app_state: &AppState,
) {
    // Subscribe FIRST so any update emitted between snapshot read and
    // subscribe is queued in the broadcast buffer rather than lost.
    let mut rx = app_state.session_status_tx.subscribe();

    // Read the snapshot AFTER subscribing: every event with seq >
    // snapshot.seq is then guaranteed to flow through `rx`, and every event
    // up to it (possibly also buffered in `rx`) is already folded in.
    let snapshot = WsEnvelope::reply(
        &envelope.id,
        "app",
        "session_status.snapshot",
        session_status_snapshot(&app_state.session_status_tx),
    );
    sender
        .send(Message::Text(String::from(snapshot).into()))
        .ignore_closed();

    let sender = sender.clone();
    let broadcaster = app_state.session_status_tx.clone();

    tokio::spawn(async move {
        loop {
            let received = tokio::select! {
                _ = sender.closed() => break,
                received = rx.recv() => received,
            };
            match received {
                Ok(event) => {
                    let update = WsEnvelope::new(
                        "app",
                        "session_status.update",
                        serde_json::to_value(&event).unwrap_or_else(|_| serde_json::json!({})),
                    );
                    if sender
                        .send(Message::Text(String::from(update).into()))
                        .is_err()
                    {
                        // WS connection closed
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                    warn!(
                        skipped = n,
                        "session status broadcast lagged, sending fresh snapshot",
                    );
                    let snapshot = WsEnvelope::new(
                        "app",
                        "session_status.snapshot",
                        session_status_snapshot(&broadcaster),
                    );
                    if sender
                        .send(Message::Text(String::from(snapshot).into()))
                        .is_err()
                    {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                    break;
                }
            }
        }
    });
}

/// How a subscriber recovers when the broadcast channel drops events under it.
pub(super) enum OnLag {
    /// Re-send a bare event. Safe for cues whose payload only narrows *what* to
    /// refetch: the client falls back to refetching everything, which is still
    /// correct, just broader.
    ResendBare,
    /// Drop it. For one-shot notifications, where synthesizing an event would
    /// announce something that never happened.
    Skip,
}

/// Forward a global broadcast channel to one client as `app/<action>` envelopes
/// until the socket closes.
///
/// None of the `app`-domain cues carry a `seq` or a snapshot — each is a hint to
/// refetch, not state to merge — so they differ only in the channel, the action
/// name and what a lagged subscriber deserves. Keeping one loop is what stops
/// four near-identical ones from drifting apart. `session_status` stays separate:
/// it has a seq and re-snapshots on lag.
pub(super) fn forward_app_events<T: serde::Serialize + Clone + Send + 'static>(
    sender: &WsSender,
    mut rx: tokio::sync::broadcast::Receiver<T>,
    action: &'static str,
    on_lag: OnLag,
) {
    let sender = sender.clone();
    tokio::spawn(async move {
        loop {
            // Selected on rather than left to the send below: `WsSender` is
            // unbounded, so a closed socket is only noticed when there is
            // something to send. A channel that can be quiet for hours (a
            // schedule that runs nightly) would otherwise park one task per
            // disconnected client until its next event.
            let payload = tokio::select! {
                _ = sender.closed() => break,
                received = rx.recv() => match received {
                    Ok(event) => {
                        serde_json::to_value(&event).unwrap_or_else(|_| serde_json::json!({}))
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => match on_lag {
                        OnLag::ResendBare => serde_json::json!({}),
                        OnLag::Skip => continue,
                    },
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                },
            };
            let update = WsEnvelope::new("app", action, payload);
            if sender
                .send(Message::Text(String::from(update).into()))
                .is_err()
            {
                break;
            }
        }
    });
}

/// Global feature-lifecycle events. No snapshot — the client already has the
/// feature list via REST; each event is just a cue to refetch.
fn handle_subscribe_feature_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state.feature_events_tx.subscribe(),
        "feature_event",
        OnLag::ResendBare,
    );
}

/// Global "a schedule ran" events. A schedule fires on the server's clock, into
/// a conversation the client need not have open, so this is the only thing that
/// tells the schedules sidebar its rules moved.
fn handle_subscribe_schedule_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state.schedule_events_tx.subscribe(),
        "schedule_event",
        OnLag::ResendBare,
    );
}

/// User-theme file changes. Kept off `settings_events` on purpose: a theme edit
/// must re-inject tokens promptly for the live preview to feel like an editor,
/// while the settings stream fans out into the model/provider/agent-catalog
/// refetch wave and is coalesced harder.
fn handle_subscribe_theme_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state.theme_events_tx.subscribe(),
        "theme_event",
        OnLag::ResendBare,
    );
}

/// Subscribe the client to `alacritty.toml` change events. No snapshot — each
/// event is a cue to re-fetch `GET /api/terminal/alacritty-config`. Forwards
/// every [`AlacrittyConfigChangedEvent`] as an `app/alacritty_config_event`
/// envelope until the socket closes.
async fn handle_subscribe_alacritty_config_events(sender: &WsSender, app_state: &AppState) {
    let mut rx = app_state.alacritty_config_events_tx.subscribe();
    let sender = sender.clone();
    tokio::spawn(async move {
        loop {
            let received = tokio::select! {
                _ = sender.closed() => break,
                received = rx.recv() => received,
            };
            match received {
                Ok(_event) => {
                    let update =
                        WsEnvelope::new("app", "alacritty_config_event", serde_json::json!({}));
                    if sender
                        .send(Message::Text(String::from(update).into()))
                        .is_err()
                    {
                        break;
                    }
                }
                // A lagged client just refetches — send a bare event.
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let update =
                        WsEnvelope::new("app", "alacritty_config_event", serde_json::json!({}));
                    if sender
                        .send(Message::Text(String::from(update).into()))
                        .is_err()
                    {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}
