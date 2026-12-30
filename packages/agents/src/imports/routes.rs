use axum::extract::{Json, Path, State};
use axum::routing::{get, post};
use axum::Router;
use uuid::Uuid;

use crate::error::AppError;
use crate::state::AgentsState;

use super::models::{
    ImportJobState, ImportJobStatus, ListImportConversationsResponse, ListImportProvidersResponse,
    SkipReason, SkippedRecord, StartImportRequest, StartImportResponse,
};
use super::service::{self, HistoryProvider, ImportOutcome, ImportRun};

#[utoipa::path(
    get,
    path = "/api/imports/providers",
    responses((status = 200, body = ListImportProvidersResponse))
)]
pub async fn list_import_providers_handler() -> Json<ListImportProvidersResponse> {
    Json(ListImportProvidersResponse {
        providers: service::list_import_providers().await,
    })
}

#[utoipa::path(
    get,
    path = "/api/projects/{id}/imports/{provider}/conversations",
    params(("id" = i64, Path,), ("provider" = String, Path,)),
    responses((status = 200, body = ListImportConversationsResponse))
)]
pub async fn list_provider_conversations_handler(
    State(state): State<AgentsState>,
    Path((id, provider)): Path<(i64, String)>,
) -> Result<Json<ListImportConversationsResponse>, AppError> {
    let provider = HistoryProvider::require(&provider).await?;
    let conversations = service::list_provider_conversations(
        &state.read_pool,
        &state.import_worktrees,
        id,
        &provider,
    )
    .await?;
    Ok(Json(ListImportConversationsResponse { conversations }))
}

#[utoipa::path(
    post,
    path = "/api/projects/{id}/imports/{provider}",
    params(("id" = i64, Path,), ("provider" = String, Path,)),
    request_body = StartImportRequest,
    responses((status = 200, body = StartImportResponse))
)]
pub async fn start_provider_import_handler(
    State(state): State<AgentsState>,
    Path((id, provider)): Path<(i64, String)>,
    Json(body): Json<StartImportRequest>,
) -> Result<Json<StartImportResponse>, AppError> {
    let provider = HistoryProvider::require(&provider).await?;
    start_import_job(state, id, provider, body).await
}

async fn start_import_job(
    state: AgentsState,
    id: i64,
    provider: HistoryProvider,
    body: StartImportRequest,
) -> Result<Json<StartImportResponse>, AppError> {
    if body.session_ids.is_empty() {
        return Err(AppError::BadRequest("session_ids must be non-empty".into()));
    }
    let run = ImportRun::builder()
        .read_pool(&state.read_pool)
        .write_pool(state.write_pool.clone())
        .project_id(id)
        .provider(provider)
        .seen(state.import_worktrees.clone())
        .prepare()
        .await?;
    let job_id = Uuid::new_v4().to_string();
    let total = body.session_ids.len() as u32;
    state.import_jobs.insert_running(job_id.clone(), total);

    let jobs = state.import_jobs.clone();
    let session_ids = body.session_ids;
    let worker_job_id = job_id.clone();

    tokio::spawn(async move {
        for session_id in session_ids {
            let outcome = run.import(&session_id).await;
            jobs.update(&worker_job_id, |state| {
                state.completed += 1;
                match outcome {
                    Ok(ImportOutcome::Imported(rec)) => state.imported.push(rec),
                    Ok(ImportOutcome::Skipped(rec)) => state.skipped.push(rec),
                    Err(err) => {
                        tracing::error!(
                            source_session_id = %session_id,
                            error = %err,
                            "import session failed"
                        );
                        state.skipped.push(SkippedRecord {
                            source_session_id: session_id.clone(),
                            reason: SkipReason::DbError,
                        });
                    }
                }
            });
        }
        jobs.update(&worker_job_id, |state| {
            state.status = ImportJobStatus::Done;
        });
        tracing::info!(job_id = %worker_job_id, "import job complete");
    });

    Ok(Json(StartImportResponse { job_id }))
}

#[utoipa::path(
    get,
    path = "/api/imports/jobs/{job_id}",
    params(("job_id" = String, Path,)),
    responses(
        (status = 200, body = ImportJobState),
        (status = 404, description = "Job not found")
    )
)]
pub async fn get_import_job_handler(
    State(state): State<AgentsState>,
    Path(job_id): Path<String>,
) -> Result<Json<ImportJobState>, AppError> {
    state
        .import_jobs
        .get(&job_id)
        .map(Json)
        .ok_or_else(|| AppError::NotFound(format!("import job {job_id} not found")))
}

pub fn imports_router() -> Router<AgentsState> {
    Router::new()
        .route("/api/imports/providers", get(list_import_providers_handler))
        .route(
            "/api/projects/{id}/imports/{provider}/conversations",
            get(list_provider_conversations_handler),
        )
        .route(
            "/api/projects/{id}/imports/{provider}",
            post(start_provider_import_handler),
        )
        .route("/api/imports/jobs/{job_id}", get(get_import_job_handler))
}
