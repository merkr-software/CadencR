use crate::shared::discard::IgnoreClosed;
use axum::extract::ws::Message;

use super::events::{forward_app_events, OnLag};
use crate::app_state::AppState;
use crate::domain::ws_session::handler::WsSender;
use crate::domain::ws_session::protocol::WsEnvelope;
use tracing::debug;

/// The `app` actions that subscribe to a notification stream, the rest of
/// `handle_app_action`'s; any other action is unknown and ignored.
pub(super) fn subscribe_notifications(action: &str, sender: &WsSender, app_state: &AppState) {
    match action {
        "subscribe.settings_events" => subscribe_settings_events(sender),
        "subscribe.agent_archived_events" => subscribe_agent_archived_events(sender, app_state),
        "subscribe.archive_cleanup_events" => subscribe_archive_cleanup_events(sender, app_state),
        "subscribe.remote_events" => subscribe_remote_events(sender, app_state),
        "subscribe.quota_events" => forward_app_events(
            sender,
            app_state.schedules.quotas.subscribe(),
            "quotas_changed",
            OnLag::ResendBare,
        ),
        "subscribe.pr_autopilot_events" => forward_app_events(
            sender,
            app_state.schedules.pr_autopilots.subscribe(),
            "pr_autopilot_changed",
            OnLag::ResendBare,
        ),
        "subscribe.goal_events" => forward_app_events(
            sender,
            app_state.conversations.goal_events_tx.subscribe(),
            "session_goal_changed",
            OnLag::ResendBare,
        ),
        // Clients refetch the processes of the page it names, or of every one.
        "subscribe.page_process_events" => forward_app_events(
            sender,
            app_state.plugins.page_processes.subscribe(),
            "page_processes_changed",
            OnLag::ResendBare,
        ),
        "subscribe.mesh_events" => subscribe_mesh_events(sender, app_state),
        "subscribe.provider_update_events" => subscribe_provider_update_events(sender, app_state),
        "subscribe.restart_continuation_events" => subscribe_restart_continuation_events(sender),
        "subscribe.storage_maintenance_events" => subscribe_storage_maintenance(sender, app_state),
        unknown => {
            debug!(action = %unknown, "unknown app action, ignoring");
        }
    }
}

/// Send the latest running progress before forwarding lifecycle updates.
fn subscribe_storage_maintenance(sender: &WsSender, app_state: &AppState) {
    // Subscribe first so a completion emitted while reading the snapshot stays
    // queued. A duplicate update is harmless because the frontend store replaces
    // its single maintenance status.
    let rx = app_state.storage_maintenance_events_tx.subscribe();
    if let Some(event) = app_state.storage_maintenance_events_tx.active() {
        let payload = serde_json::to_value(event).unwrap_or_else(|_| serde_json::json!({}));
        let update = WsEnvelope::new("app", "storage_maintenance", payload);
        sender
            .send(Message::Text(String::from(update).into()))
            .ignore_closed();
    }
    forward_app_events(sender, rx, "storage_maintenance", OnLag::Skip);
}

/// Remote device connections are one-shot host notifications, not state.
fn subscribe_remote_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state.mesh.remote_events_tx.subscribe(),
        "remote_connected",
        OnLag::Skip,
    );
}

/// Mesh membership, names, capabilities or reachability changed: clients
/// refetch `GET /api/mesh/nodes`. The next event replaces a lost one.
fn subscribe_mesh_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state.mesh.node.net().subscribe(),
        "mesh_nodes_changed",
        OnLag::ResendBare,
    );
    // Launches queued here for other machines: clients refetch
    // `GET /api/mesh/queue`.
    forward_app_events(
        sender,
        app_state.mesh.node.net().subscribe_queue(),
        "mesh_queue_changed",
        OnLag::ResendBare,
    );
    // A conversation here follows one on another machine and its state
    // there changed: clients refetch that conversation's remote follows. A
    // bare event (after a lag) refetches every one shown.
    forward_app_events(
        sender,
        app_state.mesh.node.net().follow.subscribe(),
        "mesh_follow_changed",
        OnLag::ResendBare,
    );
}

/// Conversations an agent archived (with an archive tool): one-shot
/// notifications every client turns into the Archive dialog's local effects.
fn subscribe_agent_archived_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state
            .projects
            .feature_events_tx
            .subscribe_agent_archived(),
        "agent_archived",
        OnLag::Skip,
    );
}

/// Archives and their cleanup steps, from any origin. A lagged client gets a
/// bare event and refetches every cleanup it shows.
fn subscribe_archive_cleanup_events(sender: &WsSender, app_state: &AppState) {
    forward_app_events(
        sender,
        app_state
            .projects
            .feature_events_tx
            .subscribe_archive_cleanup(),
        "archive_cleanup",
        OnLag::ResendBare,
    );
}

/// Settings-file changes are cues for the desktop to refetch settings.
fn subscribe_settings_events(sender: &WsSender) {
    forward_app_events(
        sender,
        crate::domain::settings_store::subscribe_changes(),
        "settings_event",
        OnLag::ResendBare,
    );
}

/// Provider version checks and update outcomes, starting with the current
/// list. Each event carries the full list, so a lagged client only needs the
/// next one; a lost outcome is reconciled from `activity` on the client.
fn subscribe_provider_update_events(sender: &WsSender, app_state: &AppState) {
    // Subscribe first so a change made while building the snapshot stays queued.
    let rx = app_state.agents.provider_updates.subscribe();
    let event = app_state
        .agents
        .provider_updates
        .snapshot()
        .into_event(None);
    let payload = serde_json::to_value(event).unwrap_or_else(|_| serde_json::json!({}));
    let update = WsEnvelope::new("app", "provider_updates", payload);
    sender
        .send(Message::Text(String::from(update).into()))
        .ignore_closed();
    forward_app_events(sender, rx, "provider_updates", OnLag::Skip);
}

/// Which agents the last restart interrupted and what this start did about
/// them: sent on subscribe while the report is fresh, then when the startup
/// pass publishes it (a client usually connects before the pass finishes).
fn subscribe_restart_continuation_events(sender: &WsSender) {
    use crate::domain::restart_continuations::{fresh_report, subscribe_reports};
    let mut rx = subscribe_reports();
    let initial = fresh_report(&rx.borrow_and_update());
    if let Some(report) = initial {
        send_restart_continuations(sender, &report);
    }
    let sender = sender.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = sender.closed() => break,
                changed = rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let report = fresh_report(&rx.borrow_and_update());
                    if let Some(report) = report {
                        if !send_restart_continuations(&sender, &report) {
                            break;
                        }
                    }
                }
            }
        }
    });
}

fn send_restart_continuations(
    sender: &WsSender,
    report: &crate::domain::restart_continuations::RestartContinuationReport,
) -> bool {
    let payload = serde_json::to_value(report).unwrap_or_else(|_| serde_json::json!({}));
    let update = WsEnvelope::new("app", "restart_continuations", payload);
    sender
        .send(Message::Text(String::from(update).into()))
        .is_ok()
}
