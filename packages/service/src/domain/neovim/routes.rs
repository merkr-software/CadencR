use std::num::ParseIntError;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::{
    routing::{get, post},
    Json, Router,
};

use crate::domain::terminal::state::TerminalState;
use crate::error::AppError;

use super::protocol::{NeovimDetectResponse, NeovimStartResponse, OpenFileRequest};

#[utoipa::path(
    post,
    path = "/api/neovim/start",
    request_body(content = i64, content_type = "application/json"),
    responses(
        (status = 200, body = NeovimStartResponse),
        (status = 500, description = "Spawn failed")
    )
)]
pub async fn start_route(
    State(state): State<TerminalState>,
    Json(feature_id): Json<i64>,
) -> Result<Json<NeovimStartResponse>, AppError> {
    let result = state.neovim_manager.start(feature_id).await?;
    Ok(Json(result))
}

#[utoipa::path(
    post,
    path = "/api/neovim/stop",
    request_body(content = i64, content_type = "application/json"),
    responses(
        (status = 200, description = "Stopped"),
        (status = 404, description = "Not running")
    )
)]
pub async fn stop_route(
    State(state): State<TerminalState>,
    Json(feature_id): Json<i64>,
) -> Result<(), AppError> {
    state.neovim_manager.stop(feature_id).await
}

#[utoipa::path(
    get,
    path = "/api/neovim/detect",
    responses((status = 200, body = NeovimDetectResponse))
)]
pub async fn detect_route() -> Json<NeovimDetectResponse> {
    let available = super::service::nvim_available().await;
    Json(NeovimDetectResponse { available })
}

/// POST /api/features/{feature_id}/neovim/open
///
/// Opens a file in the feature's Neovim session and moves the cursor to the
/// requested position. `line` and `col` are 1-indexed.
#[utoipa::path(
    post,
    path = "/api/features/{feature_id}/neovim/open",
    params(("feature_id" = String, Path, description = "Feature ID")),
    request_body = OpenFileRequest,
    responses((status = 204, description = "File opened successfully")),
)]
pub async fn open_file_route(
    State(state): State<TerminalState>,
    Path(feature_id): Path<String>,
    axum::Json(request): axum::Json<OpenFileRequest>,
) -> Result<StatusCode, AppError> {
    let feature_id: i64 = feature_id
        .parse()
        .map_err(|e: ParseIntError| AppError::BadRequest(format!("Invalid feature_id: {e}")))?;
    state
        .neovim_manager
        .open_file(feature_id, &request.path, request.line, request.col)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<TerminalState> {
    Router::new()
        .route("/api/neovim/start", axum::routing::post(start_route))
        .route("/api/neovim/stop", axum::routing::post(stop_route))
        .route("/api/neovim/detect", axum::routing::get(detect_route))
        .route(
            "/api/features/{feature_id}/neovim/open",
            post(open_file_route),
        )
        .route(
            "/api/neovim/migration",
            get(super::migration::migration_status_route)
                .post(super::migration::migrate_to_plugin_route),
        )
}

#[cfg(test)]
mod tests {
    use utoipa::OpenApi;

    #[test]
    fn lifecycle_client_requests_use_json() {
        #[derive(OpenApi)]
        #[openapi(paths(super::start_route, super::stop_route))]
        struct Api;

        let schema = serde_json::to_value(Api::openapi()).unwrap();
        for path in ["/api/neovim/start", "/api/neovim/stop"] {
            let content = &schema["paths"][path]["post"]["requestBody"]["content"];
            assert!(content.get("application/json").is_some());
            assert!(content.get("text/plain").is_none());
        }
    }
}
