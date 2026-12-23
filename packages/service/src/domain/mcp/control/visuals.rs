//! `project_visual_create`, `project_visual_edit` and `project_visual_read`,
//! answered by the service, which stores the versions (see
//! `domain::visual_artifacts`).
//!
//! Every call comes from a CadencR conversation. A new visual belongs to the
//! caller's conversation; any conversation of the same project may edit or
//! read it, because a fork copies the tool calls that drew it into another
//! conversation of the project. A visual of another project reads as not
//! found.

use std::time::Instant;

use axum::{extract::State, http::StatusCode, routing::post, Json, Router};
use serde::{Deserialize, Serialize};

use super::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::app_state::AppState;
use crate::domain::visual_artifacts::{
    self as visuals, check_html, edit_visual, normalize_title, version_not_found, visual_not_found,
    BaseVersion, VisualEdit, VisualVersionDto,
};
use crate::error::AppError;

pub(crate) const VISUAL_CREATE_ENDPOINT: &str = "/internal/mcp/project/visuals/create";
pub(crate) const VISUAL_EDIT_ENDPOINT: &str = "/internal/mcp/project/visuals/edit";
pub(crate) const VISUAL_READ_ENDPOINT: &str = "/internal/mcp/project/visuals/read";

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route(VISUAL_CREATE_ENDPOINT, post(create_visual_handler))
        .route(VISUAL_EDIT_ENDPOINT, post(edit_visual_handler))
        .route(VISUAL_READ_ENDPOINT, post(read_visual_handler))
}

#[derive(Debug, Deserialize)]
struct CreateVisualRequest {
    source_feature_id: i64,
    source_session_id: i64,
    title: String,
    html: String,
}

#[derive(Debug, Deserialize)]
struct EditVisualRequest {
    source_feature_id: i64,
    source_session_id: i64,
    visual_id: i64,
    base_version: i64,
    edits: Vec<VisualEdit>,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReadVisualRequest {
    source_feature_id: i64,
    source_session_id: i64,
    visual_id: i64,
    #[serde(default)]
    version: Option<i64>,
}

/// What create and edit return to the agent: never the HTML it just sent.
#[derive(Debug, Serialize)]
struct VisualSaved {
    visual_id: i64,
    version: i64,
    title: String,
    bytes: usize,
    /// Set when an edit started from an older version than the latest, so
    /// the changes made since are not in the new version.
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
    next: String,
}

#[bon::bon]
impl VisualSaved {
    /// `base_version` is the version an edit started from; a new visual has none.
    #[builder]
    fn new(
        visual_id: i64,
        version: i64,
        base_version: Option<i64>,
        title: String,
        bytes: usize,
    ) -> Self {
        Self {
            visual_id,
            version,
            title,
            bytes,
            warning: base_version.and_then(|base| skipped_versions(base, version)),
            next: format!(
                "To change this visual, call project_visual_edit with visual_id={visual_id} \
                 and base_version={version}; never create it again."
            ),
        }
    }
}

/// Why `version`, made from `base`, lacks changes: the versions stored
/// between them (a parallel edit, or one from a fork or a rewind), if any.
/// Versions are numbered in order, so the latest before it is `version - 1`.
fn skipped_versions(base: i64, version: i64) -> Option<String> {
    let latest = version - 1;
    if base >= latest {
        return None;
    }
    let skipped = if base + 1 == latest {
        format!("version {latest} was already newer: its changes are")
    } else {
        format!(
            "versions {}-{latest} were already newer: their changes are",
            base + 1
        )
    };
    Some(format!(
        "Version {version} was made from version {base}, but {skipped} not in version \
         {version}. That is expected after a rewind; otherwise, read the newer versions \
         with project_visual_read to see what was left out."
    ))
}

#[derive(Debug, Serialize)]
struct VisualRead {
    visual_id: i64,
    version: i64,
    latest_version: i64,
    title: String,
    html: String,
}

async fn create_visual_handler(
    State(state): State<AppState>,
    Json(body): Json<CreateVisualRequest>,
) -> Result<Json<VisualSaved>, AppError> {
    let started_at = Instant::now();
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    let result = save_new_visual(&state, &source, &body).await;
    audited(&state, "project_visual_create", &source, result, started_at).await
}

async fn edit_visual_handler(
    State(state): State<AppState>,
    Json(body): Json<EditVisualRequest>,
) -> Result<Json<VisualSaved>, AppError> {
    let started_at = Instant::now();
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    let result = save_edited_visual(&state, &source, &body).await;
    audited(&state, "project_visual_edit", &source, result, started_at).await
}

async fn read_visual_handler(
    State(state): State<AppState>,
    Json(body): Json<ReadVisualRequest>,
) -> Result<Json<VisualRead>, AppError> {
    let started_at = Instant::now();
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    let result = read_visual(&state, &source, &body).await;
    audited(&state, "project_visual_read", &source, result, started_at).await
}

/// `result` once its audit row is recorded. The row holds sizes and error
/// messages, never the HTML or the text of an edit: no message quotes them.
async fn audited<T: Serialize>(
    state: &AppState,
    tool_name: &str,
    source: &SessionScope,
    result: Result<T, AppError>,
    started_at: Instant,
) -> Result<Json<T>, AppError> {
    let (status, error, size) = audit_outcome(&result);
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-project",
            tool_name,
            source_session_id: Some(source.session_id),
            source_feature_id: Some(source.feature_id),
            source_project_id: Some(source.project_id),
            target_session_id: None,
            target_feature_id: None,
            target_project_id: None,
            status,
            result_size_bytes: size,
            latency_ms: elapsed_ms(started_at),
            error: error.as_deref(),
        },
    )
    .await?;
    result.map(Json)
}

async fn save_new_visual(
    state: &AppState,
    source: &SessionScope,
    body: &CreateVisualRequest,
) -> Result<VisualSaved, AppError> {
    require_conversation(source, body.source_feature_id)?;
    let title = normalize_title(&body.title).map_err(invalid_visual)?;
    check_html(&body.html).map_err(invalid_visual)?;
    let visual_id = visuals::create_visual()
        .pool(&state.write_pool)
        .feature_id(source.feature_id)
        .session_id(source.session_id)
        .title(&title)
        .html(&body.html)
        .call()
        .await?;
    Ok(VisualSaved::builder()
        .visual_id(visual_id)
        .version(1)
        .title(title)
        .bytes(body.html.len())
        .build())
}

async fn save_edited_visual(
    state: &AppState,
    source: &SessionScope,
    body: &EditVisualRequest,
) -> Result<VisualSaved, AppError> {
    require_conversation(source, body.source_feature_id)?;
    require_visible(state, source, body.visual_id).await?;
    let base = stored_version(state, body.visual_id, body.base_version).await?;
    let edited = edit_visual(
        BaseVersion {
            version: base.version,
            title: &base.title,
            html: &base.html,
        },
        &body.edits,
        body.title.as_deref(),
    )
    .map_err(|message| AppError::coded(StatusCode::BAD_REQUEST, "INVALID_VISUAL_EDIT", message))?;
    let version = visuals::add_version()
        .pool(&state.write_pool)
        .visual_id(body.visual_id)
        .parent_version(base.version)
        .session_id(source.session_id)
        .title(&edited.title)
        .html(&edited.html)
        .call()
        .await?;
    Ok(VisualSaved::builder()
        .visual_id(body.visual_id)
        .version(version)
        .base_version(base.version)
        .bytes(edited.html.len())
        .title(edited.title)
        .build())
}

async fn read_visual(
    state: &AppState,
    source: &SessionScope,
    body: &ReadVisualRequest,
) -> Result<VisualRead, AppError> {
    require_conversation(source, body.source_feature_id)?;
    require_visible(state, source, body.visual_id).await?;
    let latest = visuals::latest_version(&state.read_pool, body.visual_id)
        .await?
        .ok_or_else(|| visual_not_found(body.visual_id))?;
    let stored = stored_version(state, body.visual_id, body.version.unwrap_or(latest)).await?;
    Ok(VisualRead {
        visual_id: stored.visual_id,
        version: stored.version,
        latest_version: latest,
        title: stored.title,
        html: stored.html,
    })
}

fn invalid_visual(message: String) -> AppError {
    AppError::coded(StatusCode::BAD_REQUEST, "INVALID_VISUAL", message)
}

/// The visual exists and belongs to the caller's project.
async fn require_visible(
    state: &AppState,
    source: &SessionScope,
    visual_id: i64,
) -> Result<(), AppError> {
    match visuals::visual_project(&state.read_pool, visual_id).await? {
        Some(project_id) if project_id == source.project_id => Ok(()),
        _ => Err(visual_not_found(visual_id)),
    }
}

/// A version of a visible visual, or a not found naming its latest version.
async fn stored_version(
    state: &AppState,
    visual_id: i64,
    version: i64,
) -> Result<VisualVersionDto, AppError> {
    if let Some(stored) = visuals::version(&state.read_pool, visual_id, version).await? {
        return Ok(stored);
    }
    let latest = visuals::latest_version(&state.read_pool, visual_id).await?;
    Err(version_not_found(visual_id, version, latest))
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::{json, Value};

    use super::super::schedule_scope::test_support::post;
    use super::*;
    use crate::domain::visual_artifacts::test_support::visual_pool;

    async fn state() -> AppState {
        AppState::with_pool(visual_pool().await)
    }

    /// From session 777 in conversation 42 unless `source` says otherwise.
    fn from(source: (i64, i64), body: Value) -> Value {
        let mut body = body;
        body["source_feature_id"] = json!(source.0);
        body["source_session_id"] = json!(source.1);
        body
    }

    const SOURCE: (i64, i64) = (42, 777);
    /// Another conversation of the same project, as a fork.
    const FORK: (i64, i64) = (43, 778);
    /// A conversation of another project.
    const ELSEWHERE: (i64, i64) = (50, 800);

    async fn create(state: &AppState) -> i64 {
        let (status, body) = post(
            state.clone(),
            VISUAL_CREATE_ENDPOINT,
            from(
                SOURCE,
                json!({ "title": " Build times ", "html": "<h1>Builds</h1><p>p50 1.2s</p>" }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["visual_id"].as_i64().unwrap()
    }

    fn edit_body(source: (i64, i64), visual_id: i64, base: i64, old: &str, new: &str) -> Value {
        from(
            source,
            json!({ "visual_id": visual_id, "base_version": base,
                    "edits": [{ "old_text": old, "new_text": new }] }),
        )
    }

    async fn latest(state: &AppState, visual_id: i64) -> Option<i64> {
        visuals::latest_version(&state.read_pool, visual_id)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn create_stores_version_one_in_the_callers_conversation() {
        let state = state().await;
        let (status, body) = post(
            state.clone(),
            VISUAL_CREATE_ENDPOINT,
            from(
                SOURCE,
                json!({ "title": " Build times ", "html": "<p>x</p>" }),
            ),
        )
        .await;

        assert_eq!(status, StatusCode::OK, "{body}");
        let visual_id = body["visual_id"].as_i64().unwrap();
        assert_eq!(body["version"], 1);
        assert_eq!(body["title"], "Build times");
        assert_eq!(body["bytes"], 8);
        assert!(body.get("html").is_none());
        let next = body["next"].as_str().unwrap();
        assert!(
            next.contains(&format!("visual_id={visual_id} and base_version=1")),
            "{next}"
        );
        assert!(next.contains("never create it again"), "{next}");
        let owner: (i64, Option<i64>) = sqlx::query_as(
            "SELECT feature_id, created_by_session_id FROM visual_artifacts WHERE id = ?",
        )
        .bind(visual_id)
        .fetch_one(&state.read_pool)
        .await
        .unwrap();
        assert_eq!(owner, (42, Some(777)));
    }

    #[tokio::test]
    async fn invalid_visuals_are_refused_with_a_code() {
        let state = state().await;
        for body in [
            json!({ "title": "  ", "html": "<p>x</p>" }),
            json!({ "title": "t", "html": "" }),
        ] {
            let (status, answer) =
                post(state.clone(), VISUAL_CREATE_ENDPOINT, from(SOURCE, body)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
            assert_eq!(answer["code"], "INVALID_VISUAL");
        }
    }

    #[tokio::test]
    async fn edits_count_up_and_branch_from_the_base_version() {
        let state = state().await;
        let visual_id = create(&state).await;

        let (status, body) = post(
            state.clone(),
            VISUAL_EDIT_ENDPOINT,
            edit_body(SOURCE, visual_id, 1, "p50 1.2s", "p50 0.9s"),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["version"], 2);
        assert_eq!(body["title"], "Build times");
        assert!(body.get("html").is_none());
        assert!(body["next"].as_str().unwrap().contains("base_version=2"));
        assert!(body.get("warning").is_none(), "{body}");

        // A rewound conversation edits version 1 again, and renames it.
        let mut branch = edit_body(SOURCE, visual_id, 1, "<h1>Builds</h1>", "");
        branch["title"] = json!("Median only");
        let (status, body) = post(state.clone(), VISUAL_EDIT_ENDPOINT, branch).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["version"], 3);
        assert_eq!(body["title"], "Median only");
        assert_eq!(body["bytes"], "<p>p50 1.2s</p>".len());
        // Version 2's change is not in it, and the agent is told so.
        let warning = body["warning"].as_str().unwrap();
        assert!(
            warning.starts_with(
                "Version 3 was made from version 1, but version 2 was already newer: \
                 its changes are not in version 3."
            ),
            "{warning}"
        );
        let parent: Option<i64> = sqlx::query_scalar(
            "SELECT parent_version FROM visual_artifact_versions WHERE visual_id = ? AND version = 3",
        )
        .bind(visual_id)
        .fetch_one(&state.read_pool)
        .await
        .unwrap();
        assert_eq!(parent, Some(1));
    }

    #[test]
    fn skipped_versions_names_every_version_the_edit_left_out() {
        assert_eq!(skipped_versions(3, 4), None);
        let several = skipped_versions(1, 5).unwrap();
        assert!(
            several.contains(
                "but versions 2-4 were already newer: their changes are not in version 5"
            ),
            "{several}"
        );
    }

    #[tokio::test]
    async fn a_failed_edit_saves_nothing_and_says_why() {
        let state = state().await;
        let visual_id = create(&state).await;
        let mut body = from(
            SOURCE,
            json!({ "visual_id": visual_id, "base_version": 1, "edits": [
                { "old_text": "Builds", "new_text": "CI" },
                { "old_text": "p99", "new_text": "p95" }
            ] }),
        );

        let (status, answer) = post(state.clone(), VISUAL_EDIT_ENDPOINT, body.clone()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
        assert_eq!(answer["code"], "INVALID_VISUAL_EDIT");
        let error = answer["error"].as_str().unwrap();
        assert!(
            error.starts_with("edit 2: old_text not found in version 1 after edit 1"),
            "{error}"
        );
        assert!(
            error.ends_with("Nothing was saved; version 1 is unchanged."),
            "{error}"
        );
        assert_eq!(latest(&state, visual_id).await, Some(1));

        body["base_version"] = json!(9);
        let (status, answer) = post(state.clone(), VISUAL_EDIT_ENDPOINT, body).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{answer}");
        assert_eq!(answer["code"], "VISUAL_VERSION_NOT_FOUND");
        assert!(answer["error"]
            .as_str()
            .unwrap()
            .contains("its latest version is 1"));
    }

    #[tokio::test]
    async fn read_returns_the_latest_or_the_asked_version() {
        let state = state().await;
        let visual_id = create(&state).await;
        post(
            state.clone(),
            VISUAL_EDIT_ENDPOINT,
            edit_body(SOURCE, visual_id, 1, "1.2s", "0.9s"),
        )
        .await;

        let read = |version: Value| {
            let state = state.clone();
            async move {
                post(
                    state,
                    VISUAL_READ_ENDPOINT,
                    from(
                        SOURCE,
                        json!({ "visual_id": visual_id, "version": version }),
                    ),
                )
                .await
            }
        };
        let (status, latest) = read(Value::Null).await;
        assert_eq!(status, StatusCode::OK, "{latest}");
        assert_eq!(
            latest,
            json!({ "visual_id": visual_id, "version": 2, "latest_version": 2,
                    "title": "Build times", "html": "<h1>Builds</h1><p>p50 0.9s</p>" })
        );
        let (_, first) = read(json!(1)).await;
        assert_eq!(
            (first["version"].clone(), first["latest_version"].clone()),
            (json!(1), json!(2))
        );
        assert_eq!(first["html"], "<h1>Builds</h1><p>p50 1.2s</p>");
        let (status, missing) = read(json!(5)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(missing["code"], "VISUAL_VERSION_NOT_FOUND");
    }

    #[tokio::test]
    async fn a_fork_in_the_same_project_may_edit_and_read_but_another_project_may_not() {
        let state = state().await;
        let visual_id = create(&state).await;

        let (status, body) = post(
            state.clone(),
            VISUAL_EDIT_ENDPOINT,
            edit_body(FORK, visual_id, 1, "1.2s", "1.1s"),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let author: Option<i64> = sqlx::query_scalar(
            "SELECT session_id FROM visual_artifact_versions WHERE visual_id = ? AND version = 2",
        )
        .bind(visual_id)
        .fetch_one(&state.read_pool)
        .await
        .unwrap();
        assert_eq!(author, Some(778));
        let (status, _) = post(
            state.clone(),
            VISUAL_READ_ENDPOINT,
            from(FORK, json!({ "visual_id": visual_id })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        for (path, body) in [
            (
                VISUAL_EDIT_ENDPOINT,
                edit_body(ELSEWHERE, visual_id, 2, "1.1s", "1s"),
            ),
            (
                VISUAL_READ_ENDPOINT,
                from(ELSEWHERE, json!({ "visual_id": visual_id })),
            ),
            (
                VISUAL_READ_ENDPOINT,
                from(SOURCE, json!({ "visual_id": 999 })),
            ),
        ] {
            let (status, answer) = post(state.clone(), path, body).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{path}: {answer}");
            assert_eq!(answer["code"], "VISUAL_NOT_FOUND", "{path}");
        }
        assert_eq!(latest(&state, visual_id).await, Some(2));
    }

    #[derive(Debug, sqlx::FromRow)]
    struct AuditRow {
        server_name: String,
        tool_name: String,
        source: String,
        targets: i64,
        status: String,
        result_size_bytes: i64,
        latency_ms: i64,
        error: Option<String>,
    }

    async fn audit_rows(state: &AppState) -> Vec<AuditRow> {
        sqlx::query_as(
            "SELECT server_name, tool_name,
                    source_session_id || '/' || source_feature_id || '/' || source_project_id
                        AS source,
                    (target_session_id IS NOT NULL) + (target_feature_id IS NOT NULL)
                        + (target_project_id IS NOT NULL) AS targets,
                    status, result_size_bytes, latency_ms, error
             FROM mcp_tool_audit_log ORDER BY id",
        )
        .fetch_all(&state.read_pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn each_answered_call_leaves_an_audit_row_with_its_size() {
        let state = state().await;
        let visual_id = create(&state).await;
        let (_, edited) = post(
            state.clone(),
            VISUAL_EDIT_ENDPOINT,
            edit_body(SOURCE, visual_id, 1, "1.2s", "0.9s"),
        )
        .await;
        let (_, read) = post(
            state.clone(),
            VISUAL_READ_ENDPOINT,
            from(FORK, json!({ "visual_id": visual_id })),
        )
        .await;

        let rows = audit_rows(&state).await;
        let summary: Vec<_> = rows
            .iter()
            .map(|row| (row.tool_name.as_str(), row.source.as_str()))
            .collect();
        assert_eq!(
            summary,
            [
                ("project_visual_create", "777/42/7"),
                ("project_visual_edit", "777/42/7"),
                ("project_visual_read", "778/43/7"),
            ]
        );
        for row in &rows {
            assert_eq!(row.server_name, "cadencr-project", "{row:?}");
            assert_eq!((row.status.as_str(), row.targets), ("ok", 0), "{row:?}");
            assert!(row.latency_ms >= 0 && row.error.is_none(), "{row:?}");
        }
        let bytes = |body: &Value| i64::try_from(body.to_string().len()).unwrap();
        assert_eq!(rows[1].result_size_bytes, bytes(&edited));
        assert_eq!(rows[2].result_size_bytes, bytes(&read));
    }

    #[tokio::test]
    async fn a_refused_call_is_audited_with_its_reason_but_none_of_its_content() {
        let state = state().await;
        let visual_id = create(&state).await;
        let secret = "SECRET ".repeat(200);
        let mut oversized = json!({ "title": "t" });
        oversized["html"] = json!("SECRET".repeat(visuals::MAX_HTML_BYTES / 6 + 1));
        for (path, body, reason) in [
            (VISUAL_CREATE_ENDPOINT, from(SOURCE, oversized), "`html` is"),
            (
                VISUAL_CREATE_ENDPOINT,
                from((43, 777), json!({ "title": "t", "html": secret })),
                "does not belong to source_feature_id",
            ),
            (
                VISUAL_EDIT_ENDPOINT,
                edit_body(SOURCE, visual_id, 1, &secret, &secret),
                "edit 1: old_text not found",
            ),
            (
                VISUAL_READ_ENDPOINT,
                from(SOURCE, json!({ "visual_id": 999 })),
                "visual 999 was not found",
            ),
        ] {
            let before = audit_rows(&state).await.len();
            let (status, answer) = post(state.clone(), path, body).await;
            assert!(status.is_client_error(), "{answer}");
            let rows = audit_rows(&state).await;
            assert_eq!(rows.len(), before + 1, "{reason}");
            let row = rows.last().unwrap();
            assert_eq!((row.status.as_str(), row.result_size_bytes), ("error", 0));
            let error = row.error.as_deref().unwrap();
            assert!(error.contains(reason), "{error}");
            assert!(!error.contains("SECRET") && error.len() < 300, "{error}");
        }
    }

    #[tokio::test]
    async fn calls_must_come_from_a_session_of_the_claimed_conversation() {
        let state = state().await;
        let html = json!({ "title": "t", "html": "<p>x</p>" });

        let (status, _) = post(state.clone(), VISUAL_CREATE_ENDPOINT, html.clone()).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "no source session"
        );
        let (status, answer) = post(
            state.clone(),
            VISUAL_CREATE_ENDPOINT,
            from((43, 777), html.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
        let (status, _) = post(
            state.clone(),
            VISUAL_CREATE_ENDPOINT,
            from((42, 4242), html),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "unknown session");
        let created: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM visual_artifacts")
            .fetch_one(&state.read_pool)
            .await
            .unwrap();
        assert_eq!(created, 0);
    }
}
