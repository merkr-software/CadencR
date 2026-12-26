//! `POST /api/mesh/placement` on both listeners: the desktop app and paired
//! devices ask where a new task should run. No node token reaches it.

use std::time::Duration;

use axum::extract::State;
use axum::routing::post;
use axum::{Extension, Json, Router};

use super::peer_api::{by_origin_path, PeerApi};
use super::placement_query::{self, PeerProject, PlacementAnswer, PlacementQuery, Requester};
use super::view::MeshNode;
use crate::domain::mesh::state::{MeshContext, MeshState};
use crate::domain::remote::RemoteContext;
use crate::error::AppError;

/// How long one peer may take to say whether it holds the project.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(4);

pub fn router() -> Router<MeshContext> {
    Router::new().route("/api/mesh/placement", post(place_task))
}

/// Where a new task should run, and why: every machine ranked with its
/// reasons, or excluded with what stands in the way.
#[utoipa::path(post, path = "/api/mesh/placement", tag = "mesh", request_body = PlacementQuery,
    responses((status = 200, body = PlacementAnswer),
        (status = 400, description = "BAD_REQUEST: not exactly one of project_id and origin_identity, or no provider_id"),
        (status = 404, description = "NOT_FOUND: no such project here")))]
pub async fn place_task(
    State(state): State<MeshState>,
    remote: Option<Extension<RemoteContext>>,
    Json(query): Json<PlacementQuery>,
) -> Result<Json<PlacementAnswer>, AppError> {
    // A device asks for itself; the loopback caller is this machine's desktop.
    let requester = if remote.is_some() {
        Requester::Nobody
    } else {
        Requester::ThisMachine
    };
    Ok(Json(answer(&state, &query, requester).await?))
}

/// Where a task this machine starts on nobody's behalf (a schedule) should
/// run: the route's answer with no requesting machine, so this one gets no
/// preference over a less busy one.
pub(crate) async fn place(
    state: &MeshState,
    query: &PlacementQuery,
) -> Result<PlacementAnswer, AppError> {
    answer(state, query, Requester::Nobody).await
}

async fn answer(
    state: &MeshState,
    query: &PlacementQuery,
    requester: Requester,
) -> Result<PlacementAnswer, AppError> {
    let lookup = |node: MeshNode, identity: String| {
        let state = state.clone();
        async move { ask_peer(&state, &node, &identity).await }
    };
    placement_query::decide(state, query, requester, lookup).await
}

/// Whether `node` holds the project `identity`, asked with this machine's
/// node token (`projects.clone` scope).
async fn ask_peer(state: &MeshState, node: &MeshNode, identity: &str) -> PeerProject {
    let path = by_origin_path(identity);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::features::placement::ReasonCode;

    /// A schedule asks on nobody's behalf: this machine is not "the
    /// requesting machine", so it never outranks a less busy one for that.
    #[tokio::test]
    async fn a_schedule_placement_has_no_requesting_machine() {
        let state = MeshContext::quiet(crate::shared::test_query_plan::migrated_pool().await);
        let query = PlacementQuery {
            project_id: None,
            origin_identity: Some("github.com/acme/app".into()),
            provider_id: "claude_code".into(),
            model_id: None,
            exclude_unreachable: Vec::new(),
        };
        let scheduled = place(&state, &query).await.unwrap();
        let me = scheduled.ranked.iter().find(|entry| entry.is_self).unwrap();
        assert!(!me.reasons.contains(&ReasonCode::RequestingMachine));
        let desktop = answer(&state, &query, Requester::ThisMachine)
            .await
            .unwrap();
        let me = desktop.ranked.iter().find(|entry| entry.is_self).unwrap();
        assert!(me.reasons.contains(&ReasonCode::RequestingMachine));
    }
}
