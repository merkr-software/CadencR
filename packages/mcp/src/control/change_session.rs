//! `workspace_update_session` and `workspace_unarchive_session`: rename, label
//! or bring back a conversation of any project, through the same code as the
//! sidebar (`features::changes`).
//!
//! Unlike archiving, none of this disturbs a working agent, so any
//! conversation is accepted, the caller's own included: an orchestrator names
//! and labels its workers while they work.

use axum::{extract::State, Json};
use serde::{Deserialize, Deserializer, Serialize};

use super::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::error::AppError;
use crate::state::McpControlContext;
use cadencr_projects::features::changes;

pub(crate) const UPDATE_SESSION_ENDPOINT: &str = "/internal/mcp/workspace/update-session";
pub(crate) const UNARCHIVE_SESSION_ENDPOINT: &str = "/internal/mcp/workspace/unarchive-session";

#[derive(Debug, Deserialize)]
struct Target {
    source_feature_id: i64,
    source_session_id: i64,
    session_id: i64,
}

#[derive(Debug, Deserialize)]
struct UpdateSessionRequest {
    #[serde(flatten)]
    target: Target,
    title: Option<String>,
    /// Absent keeps the label, `null` clears it.
    #[serde(default, deserialize_with = "present")]
    label: Option<Option<String>>,
}

fn present<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

/// The conversation as the call left it.
#[derive(Debug, Serialize, sqlx::FromRow)]
struct ConversationState {
    #[sqlx(skip)]
    session_id: i64,
    feature_id: i64,
    project_id: i64,
    title: String,
    label: Option<String>,
    archived: bool,
}

pub(super) fn routes() -> axum::Router<McpControlContext> {
    use axum::routing::post;
    axum::Router::new()
        .route(UPDATE_SESSION_ENDPOINT, post(update_session_handler))
        .route(UNARCHIVE_SESSION_ENDPOINT, post(unarchive_session_handler))
}

async fn update_session_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<UpdateSessionRequest>,
) -> Result<Json<ConversationState>, AppError> {
    audited(
        &state,
        "workspace_update_session",
        &body.target,
        async |target: &SessionScope| {
            let label = body.label.as_ref().map(Option::as_deref);
            update(&state, target, body.title.as_deref(), label).await
        },
    )
    .await
}

async fn unarchive_session_handler(
    State(state): State<McpControlContext>,
    Json(target): Json<Target>,
) -> Result<Json<ConversationState>, AppError> {
    audited(
        &state,
        "workspace_unarchive_session",
        &target,
        async |target: &SessionScope| {
            // Already active: nothing to bring back, and nothing to announce.
            if conversation_state(&state, target).await?.archived {
                changes::unarchive(&state.projects, target.feature_id).await?;
            }
            Ok(())
        },
    )
    .await
}

async fn update(
    state: &McpControlContext,
    target: &SessionScope,
    title: Option<&str>,
    label: Option<Option<&str>>,
) -> Result<(), AppError> {
    // Everything is checked before anything is written.
    let title = title.map(str::trim);
    if title.is_some_and(str::is_empty) {
        return Err(AppError::BadRequest("title must not be blank".into()));
    }
    if title.is_none() && label.is_none() {
        return Err(AppError::BadRequest(
            "nothing to change: pass title, label or both".into(),
        ));
    }
    changes::update(&state.projects, target.feature_id, title, label).await
}

async fn conversation_state(
    state: &McpControlContext,
    target: &SessionScope,
) -> Result<ConversationState, AppError> {
    let mut conversation: ConversationState = sqlx::query_as(
        "SELECT id AS feature_id, project_id, title, label, status = 'archived' AS archived \
         FROM features WHERE id = ?",
    )
    .bind(target.feature_id)
    .fetch_optional(&state.write_pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("conversation {}", target.feature_id)))?;
    conversation.session_id = target.session_id;
    Ok(conversation)
}

/// Resolve the caller and its target, run `change`, answer with the
/// conversation it left, and record the call, refused or not.
async fn audited(
    state: &McpControlContext,
    tool_name: &'static str,
    request: &Target,
    change: impl AsyncFnOnce(&SessionScope) -> Result<(), AppError>,
) -> Result<Json<ConversationState>, AppError> {
    let started_at = std::time::Instant::now();
    let source = resolve_session_scope(&state.write_pool, request.source_session_id).await?;
    let mut target = None;
    let result = async {
        require_conversation(&source, request.source_feature_id)?;
        let resolved = resolve_session_scope(&state.write_pool, request.session_id).await?;
        let resolved = target.insert(resolved);
        change(resolved).await?;
        conversation_state(state, resolved).await
    }
    .await;
    let (status, error, result_size_bytes) = audit_outcome(&result);
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-workspace",
            tool_name,
            source_session_id: Some(source.session_id),
            source_feature_id: Some(source.feature_id),
            source_project_id: Some(source.project_id),
            target_session_id: target.as_ref().map(|target| target.session_id),
            target_feature_id: target.as_ref().map(|target| target.feature_id),
            target_project_id: target.as_ref().map(|target| target.project_id),
            status,
            result_size_bytes,
            latency_ms: elapsed_ms(started_at),
            error: error.as_deref(),
        },
    )
    .await?;
    result.map(Json)
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::{json, Value};
    use sqlx::SqlitePool;

    use super::super::schedule_scope::test_support::{post, session};
    use super::{UNARCHIVE_SESSION_ENDPOINT, UPDATE_SESSION_ENDPOINT};
    use crate::state::McpControlContext;
    use cadencr_conversations::test_support::fixture;

    /// A caller in one project and a working conversation in another.
    struct Fixture {
        pool: SqlitePool,
        state: McpControlContext,
        caller: (i64, i64),
        target: (i64, i64),
    }

    impl Fixture {
        async fn new() -> Self {
            let (pool, _, caller_feature) = fixture().await;
            let caller = (caller_feature, session(&pool, caller_feature).await);
            let project: i64 = sqlx::query_scalar(
                "INSERT INTO projects (name, path) VALUES ('Other', '/tmp/other') RETURNING id",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            let feature: i64 = sqlx::query_scalar(
                "INSERT INTO features (project_id, title) VALUES (?, 'Worker') RETURNING id",
            )
            .bind(project)
            .fetch_one(&pool)
            .await
            .unwrap();
            Self {
                state: McpControlContext::quiet(pool.clone()),
                target: (feature, session(&pool, feature).await),
                pool,
                caller,
            }
        }

        async fn call(&self, path: &str, session_id: i64, extra: Value) -> (StatusCode, Value) {
            let mut body = json!({
                "source_feature_id": self.caller.0,
                "source_session_id": self.caller.1,
                "session_id": session_id,
            });
            for (key, value) in extra.as_object().unwrap() {
                body[key] = value.clone();
            }
            post(self.state.clone(), path, body).await
        }

        async fn update(&self, extra: Value) -> (StatusCode, Value) {
            self.call(UPDATE_SESSION_ENDPOINT, self.target.1, extra)
                .await
        }
    }

    #[tokio::test]
    async fn labels_a_working_conversation_of_another_project_and_refreshes_the_sidebar() {
        let fixture = Fixture::new().await;
        let mut events = fixture.state.projects.feature_events_tx.subscribe();

        let (code, body) = fixture.update(json!({ "label": "  Needs review " })).await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["label"], "Needs review");
        assert_eq!(body["title"], "Worker");
        assert_eq!(events.try_recv().unwrap().feature_id, fixture.target.0);

        // Absent keeps the label; null and blank clear it.
        let (_, body) = fixture.update(json!({ "title": "Renamed" })).await;
        assert_eq!(body["label"], "Needs review");
        for cleared in [json!(null), json!("  ")] {
            fixture.update(json!({ "label": "x" })).await;
            let (code, body) = fixture.update(json!({ "label": cleared })).await;
            assert_eq!(code, StatusCode::OK, "{body}");
            assert_eq!(body["label"], Value::Null);
        }
    }

    #[tokio::test]
    async fn a_title_and_a_label_set_together_are_announced_once() {
        let fixture = Fixture::new().await;
        let mut events = fixture.state.projects.feature_events_tx.subscribe();

        let (code, body) = fixture
            .update(json!({ "title": "Login fix", "label": "Review" }))
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(
            (&body["title"], &body["label"]),
            (&json!("Login fix"), &json!("Review"))
        );
        assert_eq!(events.try_recv().unwrap().feature_id, fixture.target.0);
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_rename_outlives_the_automatic_title_being_generated() {
        use cadencr_projects::features::repository::{
            manual_title_revision, update_generated_title,
        };
        use cadencr_projects::features::title::GeneratedTitlePolicy;

        let fixture = Fixture::new().await;
        let (pool, feature) = (&fixture.pool, fixture.target.0);
        let before = manual_title_revision(pool, feature).await.unwrap();

        let (code, body) = fixture.update(json!({ "title": " Login fix " })).await;
        assert_eq!(code, StatusCode::OK, "{body}");
        for policy in [
            GeneratedTitlePolicy::PreserveManualTitle,
            GeneratedTitlePolicy::ReplaceIfManualTitleUnchanged {
                revision: before.as_deref(),
            },
        ] {
            assert!(!update_generated_title(pool, feature, "Generated", policy)
                .await
                .unwrap());
        }
        let title: String = sqlx::query_scalar("SELECT title FROM features WHERE id = ?")
            .bind(feature)
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(title, "Login fix");
    }

    #[tokio::test]
    async fn a_refused_update_changes_nothing_and_is_audited() {
        let fixture = Fixture::new().await;
        for extra in [json!({}), json!({ "title": "  ", "label": "kept out" })] {
            let (code, body) = fixture.update(extra).await;
            assert_eq!(code, StatusCode::BAD_REQUEST, "{body}");
        }
        let (code, _) = fixture
            .call(UPDATE_SESSION_ENDPOINT, 9_999, json!({ "label": "x" }))
            .await;
        assert_eq!(code, StatusCode::NOT_FOUND);
        let (title, label): (String, Option<String>) =
            sqlx::query_as("SELECT title, label FROM features WHERE id = ?")
                .bind(fixture.target.0)
                .fetch_one(&fixture.pool)
                .await
                .unwrap();
        assert_eq!((title.as_str(), label), ("Worker", None));
        let audited: Vec<(Option<i64>, Option<i64>)> = sqlx::query_as(
            "SELECT target_session_id, target_feature_id FROM mcp_tool_audit_log \
             WHERE server_name = 'cadencr-workspace' AND tool_name = 'workspace_update_session' \
               AND status = 'error' ORDER BY id",
        )
        .fetch_all(&fixture.pool)
        .await
        .unwrap();
        let (feature, session) = fixture.target;
        assert_eq!(
            audited,
            [
                (Some(session), Some(feature)),
                (Some(session), Some(feature)),
                (None, None)
            ]
        );
    }

    #[tokio::test]
    async fn unarchives_once_and_announces_it_once() {
        let fixture = Fixture::new().await;
        sqlx::query(
            "UPDATE features SET status = 'archived', archived_at = datetime('now') WHERE id = ?",
        )
        .bind(fixture.target.0)
        .execute(&fixture.pool)
        .await
        .unwrap();
        let mut events = fixture.state.projects.feature_events_tx.subscribe();
        for _ in 0..2 {
            let (code, body) = fixture
                .call(UNARCHIVE_SESSION_ENDPOINT, fixture.target.1, json!({}))
                .await;
            assert_eq!(code, StatusCode::OK, "{body}");
            assert_eq!(body["archived"], false);
        }
        assert_eq!(events.try_recv().unwrap().feature_id, fixture.target.0);
        assert!(events.try_recv().is_err());
        let archived_at: Option<String> =
            sqlx::query_scalar("SELECT archived_at FROM features WHERE id = ?")
                .bind(fixture.target.0)
                .fetch_one(&fixture.pool)
                .await
                .unwrap();
        assert_eq!(archived_at, None);
    }
}
