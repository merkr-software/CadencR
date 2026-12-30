use tracing::info;

use crate::state::ConversationsContext;
use cadencr_agents::adapter::RuntimeSpawnConfig;

use super::super::control_policy::arm_bypass_for_respawn;
use super::super::detached_runtime::{resume_session_id, DetachedRuntime};
use super::super::helpers::SESSION_STATE_UNREADABLE;
use super::super::{QueryState, SdkHandle, WsSender};
use super::prompt_suggestions::suggestion_choice_changed;
use super::respawn_deferral::{notify_change_deferred, respawn_deferral, RespawnDeferral};

pub(in crate::ws_session) struct DispatchChanges {
    pub(in crate::ws_session) model_changed: bool,
    pub(in crate::ws_session) mode_changed: bool,
    pub(in crate::ws_session) access_changed: bool,
    pub(in crate::ws_session) effort_changed: bool,
    pub(in crate::ws_session) profile_changed: bool,
    pub(in crate::ws_session) overrides_changed: bool,
    pub(in crate::ws_session) suggestions_changed: bool,
    pub(in crate::ws_session) needs_respawn: bool,
    /// A respawn was due but the live runtime still owes the agent work (a
    /// running turn, a background task or a scheduled wake-up), so it was
    /// kept: the prompt steers it and the respawn waits for a later prompt.
    pub(in crate::ws_session) respawn_deferred: Option<RespawnDeferral>,
}

/// Respawn the runtime when a setting it was spawned with changed and nothing
/// it still owes the agent would be cut off. The handle is reset to Pending
/// here; the caller closes the returned runtime once the session lock is
/// released (see `detached_runtime`).
pub(in crate::ws_session) async fn apply_respawn_if_needed(
    handle: &mut SdkHandle,
    app_state: &ConversationsContext,
    db_session_id: i64,
) -> (DispatchChanges, Option<DetachedRuntime>) {
    let mut changes = dispatch_changes(handle);
    let QueryState::Active { query, .. } = &handle.state else {
        return (changes, None);
    };
    let query = query.clone();
    if suggestion_choice_changed(&query).await {
        changes.suggestions_changed = true;
        changes.needs_respawn = true;
    }
    if !changes.needs_respawn {
        return (changes, None);
    }
    if let Some(deferral) = respawn_deferral(app_state, db_session_id, &query) {
        info!(
            db_session_id,
            ?deferral,
            "runtime config changed but the runtime still owes the agent work; deferring respawn"
        );
        changes.needs_respawn = false;
        changes.respawn_deferred = Some(deferral);
        return (changes, None);
    }
    log_respawn(handle, db_session_id);
    // The respawn goes ahead with bypass off (the safe branch); the read
    // failure is reported once the caller has released the session lock.
    let notice = arm_bypass_for_respawn(handle, &app_state.read_pool)
        .await
        .err()
        .map(|error| {
            let message = format!(
                "Cadencr could not read the bypass permissions setting ({error}). Bypass stays off."
            );
            (SESSION_STATE_UNREADABLE, message)
        });
    let runtime_session_id = resume_session_id(&query, &handle.runtime_provider).await;
    reset_handle_to_pending(handle, runtime_session_id);
    let retired = DetachedRuntime::of(handle, query, db_session_id, &app_state.session_runtimes)
        .with_notice(notice);
    (changes, Some(retired))
}

/// What a deferred respawn leaves unapplied, as user-facing labels. Model
/// changes are already applied to the live runtime when they are made, so only
/// the respawn-only settings are listed.
fn deferred_changes(changes: &DispatchChanges) -> Vec<&'static str> {
    if changes.respawn_deferred.is_none() {
        return Vec::new();
    }
    [
        // Mode changes apply live, except enabling Claude bypass (see
        // `session_control::mode`) and what a runtime keeps of its spawn mode
        // (`applies_permission_mode_in_place`). The suggestions switch is an
        // app setting, not something this prompt asked for: it waits silently.
        (changes.mode_changed, "permission mode"),
        (changes.effort_changed, "reasoning effort"),
        (changes.profile_changed, "profile"),
        (changes.access_changed, "access mode"),
        (changes.overrides_changed, "runtime settings"),
    ]
    .into_iter()
    .filter_map(|(changed, label)| changed.then_some(label))
    .collect()
}

/// Tell the sender which of its setting changes wait for the runtime's
/// background work: the prompt still goes through, on the current settings.
pub(in crate::ws_session) fn notify_deferred_respawn(
    sender: &WsSender,
    envelope_id: &str,
    changes: &DispatchChanges,
) {
    let pending = deferred_changes(changes);
    if let (Some(reason), false) = (changes.respawn_deferred, pending.is_empty()) {
        notify_change_deferred(sender, envelope_id, &pending, reason);
    }
}

pub(in crate::ws_session) fn dispatch_changes(handle: &SdkHandle) -> DispatchChanges {
    dispatch_changes_for_active(handle, matches!(&handle.state, QueryState::Active { .. }))
}

/// Whether the live runtime still holds permissions of an older permission or
/// access mode, or the other choice of suggested messages, paid for each turn.
/// Every prompt, whoever sends it, must then try to respawn it; work the
/// runtime still owes ([`RespawnDeferral`]) can only put that off.
pub(in crate::ws_session) async fn runtime_outdated(handle: &SdkHandle) -> bool {
    let QueryState::Active { query, .. } = &handle.state else {
        return false;
    };
    let changes = dispatch_changes(handle);
    changes.mode_changed || changes.access_changed || suggestion_choice_changed(query).await
}

fn dispatch_changes_for_active(handle: &SdkHandle, is_active: bool) -> DispatchChanges {
    let model_changed = handle.desired_model != handle.spawned_model;
    let mode_changed = handle.desired_permission_mode != handle.spawned_permission_mode;
    let access_changed = handle.desired_access_mode != handle.spawned_access_mode;
    let effort_changed = handle.desired_thinking_effort != handle.spawned_thinking_effort;
    let profile_changed = handle.desired_claude_profile != handle.spawned_claude_profile;
    let overrides_changed = handle.config.runtime_overrides_dirty;
    DispatchChanges {
        model_changed,
        mode_changed,
        access_changed,
        effort_changed,
        profile_changed,
        overrides_changed,
        // Read from the live runtime, only when a prompt may respawn it.
        suggestions_changed: false,
        respawn_deferred: None,
        needs_respawn: is_active
            && (model_changed
                || mode_changed
                || access_changed
                || effort_changed
                || profile_changed
                || overrides_changed),
    }
}

fn log_respawn(handle: &SdkHandle, db_session_id: i64) {
    info!(
        db_session_id,
        old_model = ?handle.spawned_model,
        new_model = ?handle.desired_model,
        old_mode = ?handle.spawned_permission_mode,
        new_mode = ?handle.desired_permission_mode,
        old_access_mode = ?handle.spawned_access_mode,
        new_access_mode = ?handle.desired_access_mode,
        old_effort = ?handle.spawned_thinking_effort,
        new_effort = ?handle.desired_thinking_effort,
        old_claude_profile = ?handle.spawned_claude_profile,
        new_claude_profile = ?handle.desired_claude_profile,
        "runtime config changed, respawning runtime with --resume"
    );
}

pub(in crate::ws_session) fn reset_handle_to_pending(
    handle: &mut SdkHandle,
    resume_session_id: Option<String>,
) {
    let options = RuntimeSpawnConfig {
        cwd: handle.config.cwd.clone(),
        permission_mode: handle.desired_permission_mode.clone(),
        access_mode: handle.desired_access_mode.clone(),
        model: handle.desired_model.clone(),
        thinking_effort: handle.desired_thinking_effort.clone(),
        fast_mode: handle.config.fast_mode,
        system_prompt: handle.config.system_prompt.clone(),
        resume_session_id,
        allow_bypass_permissions: handle.config.allow_bypass_permissions,
        env: handle.config.env.clone(),
        env_unset: handle.config.env_unset.clone(),
        profile: handle.config.claude_profile.clone(),
        overrides: handle.config.overrides.clone(),
        profile_revision: handle.config.profile_revision.clone(),
        profile_state_identity: handle.config.profile_state_identity.clone(),
        ..RuntimeSpawnConfig::default()
    };
    handle.spawned_model = handle.desired_model.clone();
    handle.spawned_permission_mode = handle.desired_permission_mode.clone();
    handle.spawned_access_mode = handle.desired_access_mode.clone();
    handle.spawned_thinking_effort = handle.desired_thinking_effort.clone();
    handle.spawned_claude_profile = handle.desired_claude_profile.clone();
    handle.config.permission_mode = handle.desired_permission_mode.clone();
    handle.config.access_mode = handle.desired_access_mode.clone();
    handle.config.thinking_effort = handle.desired_thinking_effort.clone();
    handle.config.claude_profile = handle.desired_claude_profile.clone();
    handle.config.runtime_overrides_dirty = false;
    handle.state = QueryState::Pending(options);
}

pub(in crate::ws_session) fn log_dispatch_decision(
    handle: &SdkHandle,
    db_session_id: i64,
    changes: &DispatchChanges,
) {
    info!(
        db_session_id,
        desired_model = ?handle.desired_model,
        spawned_model = ?handle.spawned_model,
        desired_mode = ?handle.desired_permission_mode,
        spawned_mode = ?handle.spawned_permission_mode,
        desired_effort = ?handle.desired_thinking_effort,
        spawned_effort = ?handle.spawned_thinking_effort,
        desired_claude_profile = ?handle.desired_claude_profile,
        spawned_claude_profile = ?handle.spawned_claude_profile,
        model_changed = changes.model_changed,
        mode_changed = changes.mode_changed,
        access_changed = changes.access_changed,
        effort_changed = changes.effort_changed,
        profile_changed = changes.profile_changed,
        suggestions_changed = changes.suggestions_changed,
        needs_respawn = changes.needs_respawn,
        respawn_deferred = ?changes.respawn_deferred,
        state = match &handle.state {
            QueryState::Pending(_) => "pending",
            QueryState::Active { .. } => "active",
        },
        "prompt_send dispatch decision"
    );
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    use cadencr_agents::adapter::RuntimeSpawnConfig;

    use super::super::super::state::SessionConfig;
    use super::*;

    fn pending_handle() -> SdkHandle {
        SdkHandle {
            identity: crate::ws_session::runtime::state::RuntimeHandleIdentity::default(),
            state: QueryState::Pending(RuntimeSpawnConfig::default()),
            feature_id: 1,
            runtime_provider: cadencr_agents::claude_code::PROVIDER_ID.to_string(),
            desired_model: Some("sonnet".to_string()),
            spawned_model: Some("sonnet".to_string()),
            desired_permission_mode: None,
            spawned_permission_mode: None,
            desired_access_mode: None,
            spawned_access_mode: None,
            desired_thinking_effort: None,
            spawned_thinking_effort: None,
            desired_claude_profile: Some("bedrock".to_string()),
            spawned_claude_profile: Some("default".to_string()),
            runtime_control_endpoint: None,
            resume_session_id: None,
            config: SessionConfig {
                prompt_receipts: Default::default(),
                cwd: PathBuf::from("/tmp/test"),
                canonical_cwd: PathBuf::from("/tmp/test"),
                permission_mode: None,
                access_mode: None,
                thinking_effort: None,
                fast_mode: false,
                system_prompt: None,
                allow_bypass_permissions: false,
                claude_profile: Some("bedrock".to_string()),
                env: None,
                env_unset: Vec::new(),
                overrides: Default::default(),
                runtime_overrides_dirty: false,
                profile_revision: None,
                profile_state_identity: None,
            },
            manual_compact_start: Default::default(),
            manual_compact_spawn_pending: Arc::new(AtomicBool::new(false)),
        }
    }

    #[test]
    fn claude_profile_change_marks_active_runtime_for_respawn() {
        let handle = pending_handle();

        let changes = dispatch_changes_for_active(&handle, true);

        assert!(changes.profile_changed);
        assert!(changes.needs_respawn);
    }

    #[test]
    fn claude_profile_change_does_not_respawn_pending_runtime() {
        let handle = pending_handle();

        let changes = dispatch_changes_for_active(&handle, false);

        assert!(changes.profile_changed);
        assert!(!changes.needs_respawn);
    }

    #[test]
    fn provider_access_change_marks_active_runtime_for_respawn() {
        let mut handle = pending_handle();
        handle.runtime_provider = cadencr_agents::codex::PROVIDER_ID.to_string();
        handle.desired_access_mode = Some(cadencr_agents::adapter::RuntimeAccessMode::AutoReview);
        handle.spawned_access_mode = Some(cadencr_agents::adapter::RuntimeAccessMode::Default);
        handle.desired_claude_profile = None;
        handle.spawned_claude_profile = None;

        let changes = dispatch_changes_for_active(&handle, true);

        assert!(changes.access_changed);
        assert!(changes.needs_respawn);
    }

    mod deferral {
        use std::sync::Arc;

        use super::super::super::runtime_hold_registry::{
            register, HoldRegistration, SharedRuntimeHold,
        };
        use super::*;
        use crate::ws_session::handler::tests::support::{make_active_handle, make_test_app_state};
        use cadencr_agents::adapter::{
            RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, RuntimePermissionMode,
        };

        /// An active handle whose effort changed since spawn, with its runtime
        /// registered as running `live` background tasks.
        fn effort_changed_handle(db_session_id: i64, live: usize) -> (SdkHandle, HoldRegistration) {
            let mut handle =
                make_active_handle(1, Some("33333333-3333-4333-8333-333333333333".to_string()));
            handle.desired_thinking_effort = Some("high".to_string());
            let QueryState::Active { query, .. } = &handle.state else {
                unreachable!("make_active_handle is active");
            };
            let hold = SharedRuntimeHold::default();
            hold.observe(
                &RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other)
                    .with_background_task_count(Some(live)),
                false,
            );
            let registration = register(db_session_id, &Arc::downgrade(query), &hold);
            (handle, registration)
        }

        #[tokio::test]
        async fn respawn_waits_while_the_runtime_owes_a_resume() {
            let app_state = make_test_app_state().await;
            let (mut handle, _registration) = effort_changed_handle(9201, 1);

            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9201).await;

            assert!(
                matches!(handle.state, QueryState::Active { .. }),
                "closing the runtime would kill its background task"
            );
            assert!(retired.is_none());
            assert_eq!(
                changes.respawn_deferred,
                Some(RespawnDeferral::BackgroundWork)
            );
            assert!(!changes.needs_respawn);
            assert_eq!(deferred_changes(&changes), ["reasoning effort"]);
        }

        #[tokio::test]
        async fn respawn_proceeds_once_the_runtime_is_free() {
            let app_state = make_test_app_state().await;
            let (mut handle, _registration) = effort_changed_handle(9202, 0);

            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9202).await;

            assert!(matches!(handle.state, QueryState::Pending(_)));
            assert!(changes.needs_respawn && changes.respawn_deferred.is_none());
            assert!(deferred_changes(&changes).is_empty());
            let QueryState::Pending(options) = &handle.state else {
                unreachable!();
            };
            assert_eq!(
                options.resume_session_id.as_deref(),
                Some("33333333-3333-4333-8333-333333333333")
            );
            retired
                .expect("the replaced runtime is handed back to close")
                .close_in(&app_state)
                .await;
        }

        /// The CLI only takes the switch at launch: the next prompt restarts
        /// an idle agent with the user's new choice, and once is enough.
        #[tokio::test]
        async fn a_changed_suggestions_switch_respawns_an_idle_runtime() {
            let app_state = make_test_app_state().await;
            let (mut handle, _registration) = effort_changed_handle(9206, 0);
            handle.desired_thinking_effort = None;

            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9206).await;
            assert!(!changes.needs_respawn && retired.is_none());
            assert!(!runtime_outdated(&handle).await);

            cadencr_projects::workspace::repository::set_setting(
                &app_state.write_pool,
                "prompt_suggestions_enabled",
                "true",
            )
            .await
            .unwrap();
            // What a queued, scheduled or agent's message goes by.
            assert!(runtime_outdated(&handle).await);
            app_state.session_status_tx.broadcast_running(9206, 1);
            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9206).await;
            assert_eq!(changes.respawn_deferred, Some(RespawnDeferral::LiveTurn));
            assert!(deferred_changes(&changes).is_empty() && retired.is_none());

            app_state.session_status_tx.forget_session(9206, 1);
            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9206).await;
            assert!(changes.suggestions_changed && changes.needs_respawn);
            assert!(matches!(handle.state, QueryState::Pending(_)));
            retired.expect("respawned").close_in(&app_state).await;
        }

        #[tokio::test]
        async fn respawn_waits_for_the_running_turn() {
            let app_state = make_test_app_state().await;
            let (mut handle, _registration) = effort_changed_handle(9204, 0);
            app_state.session_status_tx.broadcast_running(9204, 1);

            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9204).await;

            assert!(
                matches!(handle.state, QueryState::Active { .. }),
                "a prompt sent mid-turn steers the turn instead of cutting it off"
            );
            assert!(retired.is_none());
            assert_eq!(changes.respawn_deferred, Some(RespawnDeferral::LiveTurn));
            assert_eq!(deferred_changes(&changes), ["reasoning effort"]);
        }

        #[tokio::test]
        async fn a_deferred_bypass_is_armed_by_the_respawn_once_the_runtime_is_free() {
            let app_state = make_test_app_state().await;
            cadencr_projects::workspace::repository::set_setting(
                &app_state.write_pool,
                "claude_bypass_permissions_enabled",
                "true",
            )
            .await
            .unwrap();
            let (mut handle, _registration) = effort_changed_handle(9203, 0);
            handle.desired_thinking_effort = None;
            handle.desired_permission_mode = Some(RuntimePermissionMode::BypassPermissions);

            let (changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9203).await;
            assert!(retired.is_some());

            assert!(changes.mode_changed && changes.needs_respawn);
            let QueryState::Pending(options) = &handle.state else {
                panic!("the runtime is respawned into bypass");
            };
            assert!(options.allow_bypass_permissions);
            assert_eq!(
                options.permission_mode,
                Some(RuntimePermissionMode::BypassPermissions)
            );
        }

        /// Found in QA: the unreadable-bypass notice was broadcast while the
        /// caller still held the session lock. It now leaves with the close.
        #[tokio::test]
        async fn an_unreadable_bypass_setting_is_reported_after_the_lock() {
            let app_state = make_test_app_state().await;
            sqlx::query("ALTER TABLE feature_settings RENAME TO feature_settings_unreadable")
                .execute(&app_state.write_pool)
                .await
                .unwrap();
            let (viewer, mut inbox) = tokio::sync::mpsc::unbounded_channel();
            app_state.ws_feature_senders.register(1, viewer).await;
            let (mut handle, _registration) = effort_changed_handle(9205, 0);
            handle.desired_thinking_effort = None;
            handle.desired_permission_mode = Some(RuntimePermissionMode::BypassPermissions);

            let (_changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9205).await;

            let QueryState::Pending(options) = &handle.state else {
                panic!("the respawn goes ahead");
            };
            assert!(!options.allow_bypass_permissions, "bypass stays off");
            assert!(inbox.try_recv().is_err(), "nothing is sent under the lock");
            retired.expect("respawned").close_in(&app_state).await;
            let mut delivered = Vec::new();
            while let Ok(message) = inbox.try_recv() {
                delivered.push(format!("{message:?}"));
            }
            assert!(
                delivered
                    .iter()
                    .any(|m| m.contains("SESSION_STATE_UNREADABLE")),
                "{delivered:?}"
            );
        }

        /// Found in QA: a command cancelled while it closed the retired
        /// runtime (a remote device revoked mid-wait) dropped the notice.
        #[tokio::test]
        async fn the_notice_survives_a_cancelled_close() {
            let app_state = make_test_app_state().await;
            sqlx::query("ALTER TABLE feature_settings RENAME TO feature_settings_unreadable")
                .execute(&app_state.write_pool)
                .await
                .unwrap();
            let (viewer, mut inbox) = tokio::sync::mpsc::unbounded_channel();
            app_state.ws_feature_senders.register(1, viewer).await;
            let (mut handle, _registration) = effort_changed_handle(9206, 0);
            handle.desired_thinking_effort = None;
            handle.desired_permission_mode = Some(RuntimePermissionMode::BypassPermissions);
            let QueryState::Active { query, .. } = &handle.state else {
                unreachable!("effort_changed_handle is active");
            };
            let query = query.clone();
            let (_changes, retired) = apply_respawn_if_needed(&mut handle, &app_state, 9206).await;

            // Hold the runtime so the close waits, then drop the command.
            let busy = query.read().await;
            let close = retired.expect("respawned").close_in(&app_state);
            let cancelled = tokio::time::timeout(std::time::Duration::from_millis(50), close).await;
            assert!(cancelled.is_err(), "the command is dropped mid-close");
            drop(busy);

            let notice = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                loop {
                    match inbox.recv().await {
                        Some(message)
                            if format!("{message:?}").contains("SESSION_STATE_UNREADABLE") =>
                        {
                            return message;
                        }
                        Some(_) => continue,
                        None => panic!("viewer channel closed"),
                    }
                }
            })
            .await;
            assert!(notice.is_ok(), "the notice is still delivered");
        }

        #[test]
        fn a_deferred_model_change_needs_no_notice() {
            // model.set already switched the live runtime's model.
            let mut handle = pending_handle();
            handle.desired_claude_profile = None;
            handle.spawned_claude_profile = None;
            handle.desired_model = Some("opus".to_string());
            let mut changes = dispatch_changes_for_active(&handle, true);
            changes.needs_respawn = false;
            changes.respawn_deferred = Some(RespawnDeferral::BackgroundWork);

            assert!(deferred_changes(&changes).is_empty());
        }
    }
}
