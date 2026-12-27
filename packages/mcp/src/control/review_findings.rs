//! `project_report_review_findings`, answered by the service: an agent's review
//! of a pull request, kept for the user (see `cadencr_conversations::forge_conversations`).
//! Nothing here reaches the forge.

use std::time::Instant;

use axum::{extract::State, routing::post, Json, Router};
use serde::{Deserialize, Serialize};

use super::audit::{audit_outcome, elapsed_ms, record_tool_audit, ToolAudit};
use super::schedule_scope::require_conversation;
use super::scope::{resolve_session_scope, SessionScope};
use crate::error::AppError;
use crate::state::McpControlContext;
use cadencr_conversations::forge_conversations::{
    check_findings, check_head, report_review, NewFinding,
};
use cadencr_git::host::detect_remote;
use cadencr_projects::projects;

pub(crate) const REVIEW_FINDINGS_ENDPOINT: &str = "/internal/mcp/project/review-findings";

const TOOL: &str = "project_report_review_findings";

pub(super) fn routes() -> Router<McpControlContext> {
    Router::new().route(REVIEW_FINDINGS_ENDPOINT, post(report_findings_handler))
}

#[derive(Debug, Deserialize)]
struct ReportRequest {
    source_feature_id: i64,
    source_session_id: i64,
    pull_request: i64,
    head_sha: String,
    #[serde(default)]
    summary: Option<String>,
    findings: Vec<NewFinding>,
}

#[derive(Debug, Serialize)]
struct Reported {
    saved: usize,
    next: &'static str,
}

async fn report_findings_handler(
    State(state): State<McpControlContext>,
    Json(body): Json<ReportRequest>,
) -> Result<Json<Reported>, AppError> {
    let started_at = Instant::now();
    let source = resolve_session_scope(&state.read_pool, body.source_session_id).await?;
    let result = save(&state, &source, &body).await;
    let (status, error, size) = audit_outcome(&result);
    record_tool_audit(
        &state.write_pool,
        ToolAudit {
            server_name: "cadencr-project",
            tool_name: TOOL,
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

async fn save(
    state: &McpControlContext,
    source: &SessionScope,
    body: &ReportRequest,
) -> Result<Reported, AppError> {
    require_conversation(source, body.source_feature_id)?;
    check_findings(&body.findings).map_err(AppError::BadRequest)?;
    let head_sha = check_head(&body.head_sha).map_err(AppError::BadRequest)?;
    if body.pull_request < 1 {
        return Err(AppError::BadRequest(
            "`pull_request` is the number of a pull request".into(),
        ));
    }
    let project = projects::repository::get_project(&state.read_pool, source.project_id).await?;
    let remote = project
        .origin_url
        .as_deref()
        .and_then(detect_remote)
        .ok_or_else(|| AppError::BadRequest("this project has no `origin` remote".into()))?;
    report_review()
        .pool(&state.write_pool)
        .feature_id(source.feature_id)
        .repository(&remote.web_base)
        .number(body.pull_request)
        .head_sha(&head_sha)
        .maybe_report(body.summary.as_deref())
        .findings(&body.findings)
        .call()
        .await?;
    Ok(Reported {
        saved: body.findings.len(),
        next: "The user sees them beside the diff in CadencR and decides what to publish. \
               Do not repeat them in full, and do not post them to the forge.",
    })
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::{json, Value};

    use super::super::schedule_scope::test_support::post;
    use super::*;
    use cadencr_conversations::forge_conversations::findings;
    use cadencr_conversations::visual_artifacts::test_support::visual_pool;

    async fn state(origin: Option<&str>) -> McpControlContext {
        let pool = visual_pool().await;
        sqlx::query("UPDATE projects SET origin_url = ? WHERE id = 7")
            .bind(origin)
            .execute(&pool)
            .await
            .unwrap();
        McpControlContext::quiet(pool)
    }

    fn report(feature: i64, line: i64) -> Value {
        json!({
            "source_feature_id": feature, "source_session_id": 777, "pull_request": 142,
            "summary": "Two risks.", "head_sha": "a".repeat(40),
            "findings": [{"path": "src/a.rs", "line": line, "severity": "must_fix", "title": "Loses the port"}]
        })
    }

    #[tokio::test]
    async fn a_review_is_kept_for_the_repository_of_the_callers_project() {
        let state = state(Some("git@github.com:acme/repo.git")).await;
        let (status, body) = post(state.clone(), REVIEW_FINDINGS_ENDPOINT, report(42, 3)).await;
        assert_eq!((status, &body["saved"]), (StatusCode::OK, &json!(1)));
        let kept = findings(&state.read_pool, "https://github.com/acme/repo", 142)
            .await
            .unwrap();
        assert_eq!(kept[0].title, "Loses the port");
        assert_eq!(kept[0].feature_id, Some(42));
    }

    #[tokio::test]
    async fn a_call_that_makes_no_sense_keeps_nothing() {
        let forged = report(43, 3);
        let malformed = report(42, 0);
        let github = Some("https://github.com/acme/repo.git");
        for (origin, call) in [(github, forged), (github, malformed), (None, report(42, 3))] {
            let state = state(origin).await;
            let (status, _) = post(state.clone(), REVIEW_FINDINGS_ENDPOINT, call).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            let kept = findings(&state.read_pool, "https://github.com/acme/repo", 142).await;
            assert!(kept.unwrap().is_empty());
        }
    }
}
