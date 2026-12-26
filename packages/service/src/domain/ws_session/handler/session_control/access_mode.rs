use std::sync::Arc;

use crate::domain::ws_session::protocol::{ModeChangedPayload, WsSessionEvent};
use tracing::error;

use super::super::super::persistence::WsSessionPersistence;
use super::super::super::protocol::{AccessModeSetPayload, WsEnvelope};
use super::super::helpers::{parse_session_id, send_error};
use super::super::types::{QueryState, SdkSessions, WsSender};
use crate::domain::agents::adapter::{
    access_mode_wire, parse_access_mode_wire, RuntimeAccessMode, RuntimeAccessModeChange,
    RuntimeSessionHandle,
};
use crate::domain::conversations::state::ConversationsContext;
use crate::domain::ws_session::runtime::capabilities::lock_with_capabilities;

pub(crate) async fn handle_access_mode_set(
    envelope: WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) {
    let Some(payload) = parse_payload(&envelope, sender) else {
        return;
    };
    let Some(access_mode) = parse_access_mode(sender, &envelope.id, &payload.mode) else {
        return;
    };
    let Some(db_session_id) = parse_session_id(&payload.session_id) else {
        send_error(
            sender,
            &envelope.id,
            "INVALID_SESSION_ID",
            "Invalid session_id",
        );
        return;
    };
    let _control = app_state
        .session_runtimes
        .claim_control(db_session_id)
        .await;
    let sdk_sessions =
        super::resolve_owner_sessions(sdk_sessions, &app_state.active_turns, db_session_id).await;
    let Some((feature_id, applied_to)) = apply_access_mode(
        sender,
        &envelope.id,
        &sdk_sessions,
        db_session_id,
        &access_mode,
    )
    .await
    else {
        return;
    };
    let mode_wire = access_mode_wire(&access_mode);
    let saved =
        persist_access_mode(sender, &envelope.id, app_state, db_session_id, mode_wire).await;
    update_cached_access_mode(&sdk_sessions, db_session_id, access_mode, applied_to, saved).await;
    if !saved {
        return;
    }
    super::reply_and_broadcast(
        app_state,
        sender,
        &envelope.id,
        feature_id,
        &WsSessionEvent::AccessModeChanged(ModeChangedPayload {
            mode: mode_wire.into(),
        }),
    )
    .await;
}

fn parse_payload(envelope: &WsEnvelope, sender: &WsSender) -> Option<AccessModeSetPayload> {
    match serde_json::from_value(envelope.payload.clone()) {
        Ok(payload) => Some(payload),
        Err(error) => {
            send_error(sender, &envelope.id, "INVALID_PAYLOAD", &error.to_string());
            None
        }
    }
}

fn parse_access_mode(sender: &WsSender, ref_id: &str, raw_mode: &str) -> Option<RuntimeAccessMode> {
    parse_access_mode_wire(raw_mode).or_else(|| {
        send_error(sender, ref_id, "INVALID_PAYLOAD", "Invalid access mode");
        None
    })
}

async fn apply_access_mode(
    sender: &WsSender,
    ref_id: &str,
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    access_mode: &RuntimeAccessMode,
) -> Option<(i64, Option<RuntimeSessionHandle>)> {
    let (feature_id, query, change) = {
        let (handle, capabilities) = match lock_with_capabilities(sdk_sessions, db_session_id).await
        {
            Ok(resolved) => resolved,
            Err(error) => {
                super::mode::send_mode_set_error(sender, ref_id, error);
                return None;
            }
        };
        let Some(change) = capabilities.access_change(access_mode) else {
            send_error(
                sender,
                ref_id,
                "MODE_NOT_SUPPORTED",
                "Access mode is not supported by this provider",
            );
            return None;
        };
        // A previous live change may have succeeded before persistence failed.
        // The runtime alone knows whether this request is redundant.
        let query = handle
            .state
            .active_query()
            .filter(|_| change != RuntimeAccessModeChange::Respawn);
        (handle.feature_id, query, change)
    };
    if let Some(query) = &query {
        if let Err(error) = query
            .read()
            .await
            .set_access_mode(access_mode.clone())
            .await
        {
            error!(db_session_id, %error, "failed to apply access mode to active runtime");
            send_error(sender, ref_id, "MODE_REJECTED_BY_CLI", &error.to_string());
            return None;
        }
    }
    Some((
        feature_id,
        query.filter(|_| change == RuntimeAccessModeChange::Live),
    ))
}

async fn persist_access_mode(
    sender: &WsSender,
    ref_id: &str,
    app_state: &ConversationsContext,
    db_session_id: i64,
    mode_wire: &str,
) -> bool {
    if let Err(error) = WsSessionPersistence::update_access_mode_static(
        &app_state.write_pool,
        db_session_id,
        mode_wire,
    )
    .await
    {
        error!(db_session_id, %error, "failed to persist access mode");
        send_error(sender, ref_id, "DB_ERROR", "Failed to persist access mode");
        return false;
    }
    true
}

async fn update_cached_access_mode(
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
    access_mode: RuntimeAccessMode,
    applied_to: Option<RuntimeSessionHandle>,
    saved: bool,
) {
    let mut sessions = sdk_sessions.lock().await;
    let Some(handle) = sessions.get_mut(&db_session_id) else {
        return;
    };
    // When the runtime still live adopted the whole change, advance
    // `spawned_access_mode` too so the next prompt doesn't respawn. Otherwise
    // (respawn-only adapter, nothing applied, or another runtime launched in
    // the meantime) it stays at the launched value and the respawn check
    // sees the change.
    let still_live = match (&handle.state, &applied_to) {
        (QueryState::Active { query, .. }, Some(applied)) => Arc::ptr_eq(query, applied),
        _ => false,
    };
    if still_live {
        handle.spawned_access_mode = Some(access_mode.clone());
    }
    // A failed write leaves the desired value unchanged. The next dispatch
    // must see any divergence with the live process, even without a retry.
    if !saved {
        return;
    }
    handle.desired_access_mode = Some(access_mode.clone());
    handle.config.access_mode = Some(access_mode.clone());
    if let QueryState::Pending(options) = &mut handle.state {
        options.access_mode = Some(access_mode);
    }
}
