//! Following a conversation across machines of the mesh, as a local
//! conversation follows its child: its gates and its turn ends come back as
//! `<cadencr-gate>` / `<cadencr-reply>` naming the machine and the
//! conversation's uuid, and the gates are answered from here.
//!
//! The machine running the conversation serves it (`served`, `peer_waits`,
//! `peer_turn`, `reply_page`, `accept`, `peer_dispatch`); the one following
//! it long-polls it (`follower`), delivers what is new (`deliver`) and
//! remembers what it delivered (`follows`).
//! Peers cannot open a WebSocket with a node token, and the followed
//! machine may be unable to call the follower, so the follower always calls.

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};

mod accept;
mod deliver;
mod follower;
mod follows;
mod peer_dispatch;
mod peer_turn;
mod peer_waits;
mod reply_page;
mod served;
mod tools;

pub(crate) use accept::{accept_peer_gate_answer, accept_peer_message, persist_peer_prompt};
pub(super) use follower::begin;
pub use follower::resume_all;
pub(crate) use follows::FollowWants;
pub use follows::RemoteFollow;
pub(crate) use peer_dispatch::dispatch_peer_prompt;
pub use peer_dispatch::recover_peer_deliveries;
pub(crate) use peer_turn::PeerWaits;
pub(crate) use peer_waits::Waiter;
pub(crate) use served::follow_session;

use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;

pub(super) fn routes() -> Router<McpControlContext> {
    Router::new()
        .route(
            "/internal/mcp/project/respond-peer-gate",
            post(tools::respond_peer_gate_handler),
        )
        .route(
            "/internal/mcp/project/send-peer-message",
            post(tools::send_peer_message_handler),
        )
        .route(
            "/internal/mcp/project/peer-session-status",
            post(tools::peer_session_status_handler),
        )
}

/// The public API: what a conversation here follows on other machines.
pub fn api_router() -> Router<McpControlContext> {
    Router::new().route(
        "/api/features/{id}/remote-follows",
        get(list_remote_follows),
    )
}

/// What a conversation here follows on other machines.
#[utoipa::path(
    get,
    path = "/api/features/{id}/remote-follows",
    params(("id" = i64, Path, description = "The following conversation's id")),
    responses(
        (status = 200, description = "Its follows, oldest first", body = Vec<RemoteFollow>),
    ),
    tag = "mesh"
)]
pub async fn list_remote_follows(
    State(state): State<McpControlContext>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<RemoteFollow>>, AppError> {
    Ok(Json(follows::list_for_feature(&state.read_pool, id).await?))
}
