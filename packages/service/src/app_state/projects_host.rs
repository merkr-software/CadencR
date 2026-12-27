//! What the rest of the service does when a conversation or a project changes, for the
//! domain that decides it (`projects`) and does not know who else is concerned.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use async_trait::async_trait;
use sqlx::{Sqlite, Transaction};

use crate::app_state::AppState;
use crate::domain::mcp::control::{merge_follow, reply_wait};
use crate::domain::mesh::project_pins;
use crate::domain::schedules;
use crate::domain::telemetry::{self, models::ProductEvent};
use crate::domain::terminal::foreground_command_counts_by_feature;
use crate::domain::ws_session::feature_envelopes::{
    send_feature_renamed_envelope, send_feature_updated_envelope,
};
use crate::domain::ws_session::runtime::prompt::release_deleted_prewarm;
use crate::domain::ws_session::runtime::relocation::hold_for_relocation;
use crate::error::AppError;
use cadencr_projects::host::{ConversationHold, Gone, ProjectsHost};
use cadencr_projects::state::ProjectsContext;

impl AppState {
    /// The projects domain, with this service to act on what it decides.
    pub fn projects_context(&self) -> ProjectsContext {
        ProjectsContext::new(self.projects.clone(), Arc::new(self.clone()))
    }
}

#[async_trait]
impl ProjectsHost for AppState {
    async fn pause_schedules(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        feature_ids: &[i64],
    ) -> Result<Vec<i64>, AppError> {
        schedules::repository::pause_for_features(tx, feature_ids).await
    }

    async fn cancel_replies(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        feature_ids: &[i64],
    ) -> Result<(), AppError> {
        reply_wait::cancel_archived(tx, feature_ids).await
    }

    fn schedules_paused(&self, schedule_ids: &[i64]) {
        schedules::service::announce_changed(&self.schedules, schedule_ids);
    }

    async fn settle_gone_workers(&self, feature_ids: &[i64], gone: Gone) -> Result<(), AppError> {
        merge_follow::settle_gone_workers(&self.mcp_control_context(), feature_ids, gone).await
    }

    fn release_tabs(&self, feature_ids: &[i64]) {
        self.plugins.presence.release_features(feature_ids);
    }

    fn close_terminals(&self, feature_id: i64) -> usize {
        self.terminal.pty_manager.kill_feature_ptys(feature_id)
    }

    fn running_terminals(&self) -> HashMap<i64, i64> {
        foreground_command_counts_by_feature(&self.terminal.pty_manager)
    }

    async fn stop_editor(&self, feature_id: i64) -> Result<(), AppError> {
        self.terminal.neovim_manager.stop(feature_id).await
    }

    fn has_desktop(&self) -> bool {
        self.mcp.browser.is_connected()
    }

    /// The browser lives in the desktop shell, reached through the same loopback
    /// bridge the browser MCP uses; its scope id is the feature id.
    async fn close_browser_tabs(&self, feature_id: i64) -> Result<Option<u64>, String> {
        self.mcp.browser.close_tabs(feature_id).await
    }

    async fn retire_runtime(&self, feature_id: i64) -> Result<(), String> {
        let retired = self
            .conversations
            .session_runtimes
            .retire_feature(feature_id)
            .await;
        release_deleted_prewarm(feature_id);
        retired
    }

    async fn forget_sessions(&self, feature_ids: &[i64]) -> Result<(), AppError> {
        for feature_id in feature_ids {
            self.conversations
                .persistence_health
                .forget_feature(*feature_id)
                .await;
        }
        self.conversations
            .session_status_tx
            .forget_deleted_sessions(&self.write_pool)
            .await?;
        Ok(())
    }

    /// The same envelopes automatic naming sends, so clients treat both alike.
    async fn title_changed(&self, feature_id: i64, title: &str) {
        for sender in self
            .conversations
            .ws_feature_senders
            .get_senders(feature_id)
            .await
        {
            send_feature_renamed_envelope(&sender, feature_id, title);
            send_feature_updated_envelope(&sender, feature_id, &["title"]);
        }
    }

    async fn label_changed(&self, feature_id: i64) {
        for sender in self
            .conversations
            .ws_feature_senders
            .get_senders(feature_id)
            .await
        {
            send_feature_updated_envelope(&sender, feature_id, &["label"]);
        }
    }

    async fn hold_conversations(
        &self,
        feature_ids: &HashSet<i64>,
    ) -> Result<Box<dyn ConversationHold>, String> {
        hold_for_relocation(&self.conversations_context(), feature_ids).await
    }

    fn project_added(&self) {
        telemetry::product(ProductEvent::ProjectAdded);
    }

    async fn preferred_machine_changed(&self, project_id: i64) -> Result<(), AppError> {
        project_pins::note_local_change(&self.mesh, project_id).await
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use axum::body::Body;
    use axum::extract::{Json, Path, State};
    use axum::http::{Request, StatusCode};
    use axum::{routing::post, Router};
    use serde_json::{json, Value};
    use sqlx::SqlitePool;
    use tower::ServiceExt;

    use super::*;
    use crate::domain::features::archive::{archive_in, archive_project_sessions, Archiver};
    use crate::domain::features::archive_cleanup::runner::{
        archive_with_cleanup, resume_browser_steps,
    };
    use crate::domain::features::archive_cleanup::{journal, StepStatus};
    use crate::domain::features::models::{ArchiveRequest, FeatureStatus};
    use crate::domain::features::service::update_status;
    use crate::domain::mcp::control::control_router;
    use crate::domain::mcp::tools::browser_bridge_config::BrowserBridgeConfig;
    use crate::domain::projects;
    use crate::domain::projects::models::SetProjectSettingRequest;
    use crate::domain::schedules::repository::test_support::once_into_conversation;
    use crate::domain::schedules::repository::{get, insert};
    use crate::domain::settings_allowlist;
    use crate::domain::workspace::routes::WriteSettingsFileRequest;
    use cadencr_conversations::test_support::fixture;

    /// A service with one project and one conversation.
    async fn state() -> (AppState, i64, i64) {
        let (pool, project, feature) = fixture().await;
        (AppState::with_pool(pool), project, feature)
    }

    async fn add_conversation(pool: &SqlitePool, project: i64, pinned: bool) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO features (project_id, title, is_pinned) VALUES (?, 'f', ?) RETURNING id",
        )
        .bind(project)
        .bind(pinned)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn add_session(pool: &SqlitePool, feature: i64) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status) \
             VALUES (?, 'session', 'paused') RETURNING id",
        )
        .bind(feature)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// What the service answers an agent's MCP tool that posts `body` to `route`.
    async fn post_control(state: &AppState, route: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::post(format!("/internal/mcp/{route}"))
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = control_router()
            .with_state(state.mcp_control_context())
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    /// `child` was spawned by `parent`.
    async fn link(pool: &SqlitePool, parent: i64, child: i64) {
        let source = add_session(pool, parent).await;
        let target = add_session(pool, child).await;
        sqlx::query(
            "INSERT INTO agent_session_links (source_session_id, target_session_id, link_type) \
             VALUES (?, ?, 'spawned')",
        )
        .bind(source)
        .bind(target)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn add_schedule(pool: &SqlitePool, feature: i64) -> i64 {
        let body = once_into_conversation(feature, "2099-01-01T09:00:00Z");
        insert(pool, body).await.unwrap().id
    }

    async fn armed(pool: &SqlitePool, ids: &[i64]) -> Vec<bool> {
        let mut values = Vec::new();
        for id in ids {
            values.push(get(pool, *id).await.unwrap().unwrap().enabled);
        }
        values
    }

    #[tokio::test]
    async fn archiving_pauses_the_schedules_of_every_archived_conversation() {
        let (state, project, selected) = state().await;
        let pool = &state.write_pool;
        let child = add_conversation(pool, project, false).await;
        let unrelated = add_conversation(pool, project, false).await;
        link(pool, selected, child).await;
        let schedules = [
            add_schedule(pool, selected).await,
            add_schedule(pool, child).await,
            add_schedule(pool, unrelated).await,
        ];

        let mut tx = pool.begin().await.unwrap();
        let request = ArchiveRequest {
            include_descendants: true,
            ..Default::default()
        };
        let archived = archive_in(&mut tx, selected, &request, Archiver::User, &state)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        assert_eq!(archived.feature_ids, vec![selected, child]);
        assert_eq!(archived.paused_schedule_ids, schedules[..2].to_vec());
        assert_eq!(armed(pool, &schedules).await, vec![false, false, true]);
    }

    #[tokio::test]
    async fn a_failed_archive_leaves_its_schedules_armed() {
        let (state, _, selected) = state().await;
        let pool = &state.write_pool;
        let schedule = add_schedule(pool, selected).await;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "CREATE TRIGGER reject_pause BEFORE UPDATE ON schedules \
             WHEN NEW.id = {schedule} BEGIN SELECT RAISE(ABORT, 'no'); END"
        )))
        .execute(pool)
        .await
        .unwrap();

        let request = ArchiveRequest::default();
        assert!(archive_with_cleanup(
            &state.projects_context(),
            selected,
            &request,
            Archiver::User
        )
        .await
        .is_err());
        let status: String = sqlx::query_scalar("SELECT status FROM features WHERE id = ?")
            .bind(selected)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(status, "active");
        assert_eq!(armed(pool, &[schedule]).await, vec![true]);
    }

    #[tokio::test]
    async fn archiving_project_sessions_pauses_only_the_archived_ones_schedules() {
        let (state, project, idle) = state().await;
        let pool = &state.write_pool;
        let pinned = add_conversation(pool, project, true).await;
        let schedules = [
            add_schedule(pool, idle).await,
            add_schedule(pool, pinned).await,
        ];

        let (response, paused) = archive_project_sessions(pool, project, &state)
            .await
            .unwrap();

        assert_eq!(response.archived_ids, vec![idle]);
        assert_eq!(paused, vec![schedules[0]]);
        assert_eq!(armed(pool, &schedules).await, vec![false, true]);
    }

    /// The `PUT /status` path: archiving pauses the conversation's schedules and
    /// reports them; unarchiving leaves them paused for the user to resume.
    #[tokio::test]
    async fn archiving_by_status_pauses_schedules_and_unarchiving_keeps_them_paused() {
        let (state, _, feature) = state().await;
        let pool = &state.write_pool;
        let schedule = add_schedule(pool, feature).await;

        let paused = update_status(pool, feature, FeatureStatus::Archived, &state)
            .await
            .unwrap();
        assert_eq!(paused, vec![schedule]);
        assert_eq!(armed(pool, &[schedule]).await, vec![false]);

        let resumed = update_status(pool, feature, FeatureStatus::Active, &state)
            .await
            .unwrap();
        assert!(resumed.is_empty());
        assert_eq!(armed(pool, &[schedule]).await, vec![false]);
    }

    /// What an archive asks about first, then ends when the user says so.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_running_in_a_terminal_is_counted_until_it_is_closed() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = crate::shared::test_env::EnvVarGuard::set("SHELL", "/bin/sh");
        let (state, _, feature) = state().await;
        let terminals = &state.terminal.pty_manager;
        terminals
            .open_terminal(feature, &std::env::temp_dir(), Some("sleep 60"))
            .await;

        tokio::time::timeout(Duration::from_secs(10), async {
            while state.running_terminals() != HashMap::from([(feature, 1)]) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the running command is counted");

        assert_eq!(state.close_terminals(feature), 1);
        assert!(state.running_terminals().is_empty());
    }

    #[tokio::test]
    async fn tabs_left_open_without_a_desktop_close_once_one_registers() {
        let (state, _, feature_id) = state().await;
        let request = ArchiveRequest {
            close_browser_tabs: true,
            ..Default::default()
        };
        let outcome = archive_with_cleanup(
            &state.projects_context(),
            feature_id,
            &request,
            Archiver::User,
        )
        .await
        .unwrap();
        assert_eq!(
            outcome.cleanup.browser_tabs.map(|step| step.status),
            Some(StepStatus::Pending)
        );

        // Like a desktop that registers before its browser is ready.
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = calls.clone();
        let app = Router::new().route(
            "/browser-bridge",
            post(move |axum::Json(body): axum::Json<Value>| {
                let seen = seen.clone();
                async move {
                    assert_eq!(body["tool_name"], "browser_close_scope_tabs");
                    if seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                        return Err((
                            axum::http::StatusCode::BAD_REQUEST,
                            "Browser manager is not ready.",
                        ));
                    }
                    Ok(axum::Json(json!({ "text": "{\"closed_tabs\":3}" })))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/browser-bridge", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        state
            .mcp
            .browser
            .register(BrowserBridgeConfig::from_raw(&url, "t").unwrap())
            .unwrap();
        let mut events = state.projects.feature_events_tx.subscribe_archive_cleanup();
        resume_browser_steps(&state.projects_context());

        let done = loop {
            let event = tokio::time::timeout(Duration::from_secs(10), events.recv())
                .await
                .unwrap()
                .unwrap();
            let step = event.cleanup.browser_tabs.clone().unwrap();
            if step.status == StepStatus::Done {
                break step;
            }
        };
        assert_eq!(done.detail.as_deref(), Some("closed 3 tab(s)"));
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert!(journal::unsettled_feature_ids(&state.read_pool)
            .await
            .unwrap()
            .is_empty());
    }

    /// An agent archiving a conversation with its tabs: the control route goes
    /// through the desktop this service knows.
    #[tokio::test]
    async fn an_agent_closes_the_target_tabs_through_the_desktop_bridge() {
        let captured: Arc<tokio::sync::Mutex<Option<Value>>> = Arc::default();
        let sink = captured.clone();
        let app = Router::new().route(
            "/browser-bridge",
            post(move |axum::Json(body): axum::Json<Value>| {
                let sink = sink.clone();
                async move {
                    *sink.lock().await = Some(body);
                    axum::Json(json!({ "text": "{\"closed_tabs\":2}" }))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/browser-bridge", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let (state, project, caller) = state().await;
        let child = add_conversation(&state.write_pool, project, false).await;
        let caller_session = add_session(&state.write_pool, caller).await;
        let child_session = add_session(&state.write_pool, child).await;
        state
            .mcp
            .browser
            .register(BrowserBridgeConfig::from_raw(&url, "t").unwrap())
            .unwrap();
        let body = json!({
            "source_feature_id": caller,
            "source_session_id": caller_session,
            "session_id": child_session,
            "close_browser_tabs": true,
        });
        let (status, body) = post_control(&state, "project/archive-session", body).await;

        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["cleanup"]["browser_tabs"]["detail"], "closed 2 tab(s)");
        let sent = captured.lock().await.take().unwrap();
        assert_eq!(sent["tool_name"], "browser_close_scope_tabs");
        assert_eq!(sent["feature_id"], child);
    }

    #[tokio::test]
    async fn an_agent_archiving_in_another_project_pauses_its_schedules() {
        let (state, _, caller) = state().await;
        let other = project_with_origin(&state, "Other").await;
        let done = add_conversation(&state.write_pool, other, false).await;
        let schedule = add_schedule(&state.write_pool, done).await;
        let body = json!({
            "source_feature_id": caller,
            "source_session_id": add_session(&state.write_pool, caller).await,
            "session_id": add_session(&state.write_pool, done).await,
        });
        let (status, body) = post_control(&state, "workspace/archive-session", body).await;

        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(armed(&state.read_pool, &[schedule]).await, [false]);
    }

    async fn project_with_origin(state: &AppState, name: &str) -> i64 {
        let dir = tempfile::tempdir().unwrap().keep();
        let project =
            projects::service::create_project(&state.write_pool, name, dir.to_str().unwrap())
                .await
                .unwrap();
        sqlx::query("UPDATE projects SET origin_identity = 'github.com/acme/routes' WHERE id = ?")
            .bind(project.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        project.id
    }

    /// Project Settings writes through these two routes; a pin changed there
    /// is published to the mesh, stamped now.
    #[tokio::test]
    async fn a_preferred_machine_written_here_is_published_to_the_mesh() {
        let state = AppState::with_pool(crate::shared::test_query_plan::migrated_pool().await);
        let id = project_with_origin(&state, "routes-pin").await;
        let studio = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
        let saved = projects::routes::set_project_setting_handler(
            State(state.projects_context()),
            Path(id),
            Json(SetProjectSettingRequest {
                key: settings_allowlist::PREFERRED_MACHINE_KEY.into(),
                value: studio.into(),
            }),
        )
        .await
        .unwrap();
        assert!(saved.0.success);
        let records = project_pins::outgoing(&state.mesh).await.unwrap();
        assert_eq!(records[0].node_id, studio);

        // The settings editor: an edit of another key publishes nothing.
        let write = |content: &str| {
            projects::routes::put_project_settings_file_handler(
                State(state.projects_context()),
                Path(id),
                Json(WriteSettingsFileRequest {
                    content: content.to_string(),
                }),
            )
        };
        let content = format!(r##"{{"preferred_machine":"{studio}","color":"#22c55e"}}"##);
        assert!(write(&content).await.unwrap().0.warnings.is_empty());
        assert_eq!(project_pins::outgoing(&state.mesh).await.unwrap(), records);
        let cleared = write(r#"{"preferred_machine":""}"#).await.unwrap();
        assert!(cleared.0.warnings.is_empty());
        let records = project_pins::outgoing(&state.mesh).await.unwrap();
        assert_eq!(records[0].node_id, "");

        // An invalid value is saved with a warning, as before, and not shared.
        let invalid = write(r#"{"preferred_machine":"Studio"}"#).await.unwrap();
        assert!(!invalid.0.warnings.is_empty());
        assert_eq!(project_pins::outgoing(&state.mesh).await.unwrap(), records);
    }
}
