//! `POST /api/mesh/placement` on both listeners: the desktop app and paired
//! devices ask where a new task should run. No node token reaches it.

use std::time::Duration;

use axum::extract::State;
use axum::routing::post;
use axum::{Extension, Json, Router};

use super::peer_api::PeerApi;
use super::placement_query::{self, PeerProject, PlacementAnswer, PlacementQuery};
use super::view::MeshNode;
use crate::app_state::AppState;
use crate::error::AppError;
use crate::remote::RemoteContext;

/// How long one peer may take to say whether it holds the project.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(4);

pub fn router() -> Router<AppState> {
    Router::new().route("/api/mesh/placement", post(place_task))
}

/// Where a new task should run, and why: every machine ranked with its
/// reasons, or excluded with what stands in the way.
#[utoipa::path(post, path = "/api/mesh/placement", tag = "mesh", request_body = PlacementQuery,
    responses((status = 200, body = PlacementAnswer),
        (status = 400, description = "BAD_REQUEST: not exactly one of project_id and origin_identity, or no provider_id"),
        (status = 404, description = "NOT_FOUND: no such project here")))]
pub async fn place_task(
    State(state): State<AppState>,
    remote: Option<Extension<RemoteContext>>,
    Json(query): Json<PlacementQuery>,
) -> Result<Json<PlacementAnswer>, AppError> {
    Ok(Json(answer(&state, &query, remote.is_some()).await?))
}

/// Where a task this machine starts by itself (a schedule) should run: the
/// route's answer, with this machine as the requesting one.
pub(crate) async fn place(
    state: &AppState,
    query: &PlacementQuery,
) -> Result<PlacementAnswer, AppError> {
    answer(state, query, false).await
}

async fn answer(
    state: &AppState,
    query: &PlacementQuery,
    from_device: bool,
) -> Result<PlacementAnswer, AppError> {
    let lookup = |node: MeshNode, identity: String| {
        let state = state.clone();
        async move { ask_peer(&state, &node, &identity).await }
    };
    placement_query::decide(state, query, from_device, lookup).await
}

/// Whether `node` holds the project `identity`, asked with this machine's
/// node token (`projects.clone` scope).
async fn ask_peer(state: &AppState, node: &MeshNode, identity: &str) -> PeerProject {
    let path = format!(
        "/api/projects/by-origin?identity={}",
        percent_encoding::utf8_percent_encode(identity, percent_encoding::NON_ALPHANUMERIC)
    );
    let call = async {
        let peer = PeerApi::connect(state, &node.id).await?;
        peer.get_unless::<serde_json::Value>(&path, "PROJECT_ORIGIN_NOT_FOUND")
            .await
    };
    match tokio::time::timeout(LOOKUP_TIMEOUT, call).await {
        Ok(Ok(Some(_))) => PeerProject::Present,
        Ok(Ok(None)) => PeerProject::Absent,
        Ok(Err(error)) => PeerProject::Failed(error.to_string()),
        Err(_) => PeerProject::Failed(format!(
            "{} did not say within {} s whether it has the project",
            node.name,
            LOOKUP_TIMEOUT.as_secs()
        )),
    }
}
