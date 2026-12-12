//! A queued launch is created once on this machine, however often its
//! machine retries the delivery: the first call claims the launch's
//! idempotency key, and later calls get the stored outcome back.
//!
//! A refusal before anything exists here releases the key, so a retry
//! starts over. A failure once the conversation exists is kept as the key's
//! final outcome (`MESH_SPAWN_FAILED`): a retry must not create a second one.

use axum::http::StatusCode;

use super::peer_spawn::{create, prepare};
use crate::app_state::AppState;
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use crate::domain::mesh::spawn_requests::{self, Claim};
use crate::error::AppError;
use crate::shared::cross_machine_id::require_canonical_uuid;
use crate::shared::discard::cleanup;

pub(super) async fn accept_once(
    state: &AppState,
    from_node: &str,
    key: &str,
    request: PeerSpawnRequest,
) -> Result<PeerSpawnResponse, AppError> {
    require_canonical_uuid(key, "idempotency_key")?;
    match spawn_requests::claim(&state.write_pool, key, from_node).await? {
        Claim::Answered(response) => return Ok(*response),
        Claim::Failed(message) => return Err(spawn_failed(&message)),
        Claim::Claimed => {}
    }
    let prepared = match prepare(state, &request).await {
        Ok(prepared) => prepared,
        Err(error) => {
            cleanup(
                spawn_requests::release(&state.write_pool, key).await,
                "release the spawn's idempotency key",
            );
            return Err(error);
        }
    };
    match create(state, from_node, request, prepared).await {
        Ok(response) => {
            // The conversation exists: answer it even if keeping the answer
            // failed (a retry then waits out the claim instead of failing).
            if let Err(error) = spawn_requests::answer(&state.write_pool, key, &response).await {
                tracing::warn!(%key, %error, "could not keep a launch's answer under its key");
            }
            Ok(response)
        }
        Err(error) => {
            let message = error.to_string();
            spawn_requests::fail(&state.write_pool, key, &message).await?;
            Err(spawn_failed(&message))
        }
    }
}

fn spawn_failed(message: &str) -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "MESH_SPAWN_FAILED",
        format!(
            "The conversation was created here but could not be completed ({message}); \
             it is not created again"
        ),
    )
}
