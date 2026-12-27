//! A queued launch is created once on this machine, however often its
//! machine retries the delivery: the first call claims the launch's
//! idempotency key, and later calls get the stored outcome back.
//!
//! A refusal before the conversation's row exists here releases the key, so
//! a retry starts over. The row and the key's record of it commit together:
//! a failure once it exists is kept as the key's final outcome
//! (`MESH_SPAWN_FAILED`), and a retry never creates a second one. The work
//! runs on its own task, so a caller that hangs up does not cut it short;
//! it holds the key until the first prompt's outcome is stored with the
//! answer, which the caller may ask for later (`lookup`). Keys are kept for
//! good: a launch may be retried after any absence.

use axum::http::StatusCode;

use super::peer_spawn::{create, prepare, settle, PendingPrompt};
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use crate::domain::mesh::spawn_requests::{self, Claim, Lookup, Owned};
use crate::error::AppError;
use crate::shared::cross_machine_id::require_canonical_uuid;
use crate::shared::discard::cleanup;

pub(super) async fn accept_once(
    state: &McpControlContext,
    from_node: &str,
    key: &str,
    request: PeerSpawnRequest,
) -> Result<PeerSpawnResponse, AppError> {
    require_canonical_uuid(key, "idempotency_key")?;
    let owned = match spawn_requests::claim(&state.write_pool, key, from_node).await? {
        Claim::Answered(response) => return Ok(*response),
        Claim::Failed(message) => return Err(spawn_failed(&message)),
        Claim::Claimed(owned) => owned,
    };
    let (state, from_node) = (state.clone(), from_node.to_string());
    tokio::spawn(async move { create_once(&state, &from_node, request, owned).await })
        .await
        .map_err(|error| AppError::internal(format!("the launch's task failed: {error}")))?
}

/// What this machine knows of the launch `key`, without creating anything.
pub(super) async fn look_up(
    state: &McpControlContext,
    from_node: &str,
    key: &str,
) -> Result<PeerSpawnResponse, AppError> {
    require_canonical_uuid(key, "idempotency_key")?;
    match spawn_requests::lookup(&state.write_pool, key, from_node).await? {
        Lookup::Answered(response) => Ok(*response),
        Lookup::Failed(message) => Err(spawn_failed(&message)),
        Lookup::InProgress => Err(spawn_requests::in_progress()),
        Lookup::Unknown => Err(AppError::coded(
            StatusCode::NOT_FOUND,
            "MESH_SPAWN_KEY_UNKNOWN",
            "no launch was created here under this key",
        )),
    }
}

async fn create_once(
    state: &McpControlContext,
    from_node: &str,
    request: PeerSpawnRequest,
    owned: Owned,
) -> Result<PeerSpawnResponse, AppError> {
    let prepared = match prepare(state, &request, Some(&owned)).await {
        Ok(prepared) => prepared,
        Err(error) => {
            cleanup(
                spawn_requests::release(&state.write_pool, &owned).await,
                "release the spawn's idempotency key",
            );
            return Err(error);
        }
    };
    let created = match create(state, from_node, request, prepared).await {
        Ok(created) => created,
        Err(error) => {
            let message = error.to_string();
            if let Err(kept) = spawn_requests::fail(&state.write_pool, &owned, &message).await {
                return Err(AppError::internal(format!(
                    "{message} (and its outcome could not be kept under its key: {kept})"
                )));
            }
            return Err(spawn_failed(&message));
        }
    };
    // The conversation exists: answer it even if keeping the answer failed
    // twice (the key's `feature_id` still refuses a second one; a later
    // lookup then reads the key as failed).
    let mut kept = spawn_requests::answer(&state.write_pool, &owned, &created.response).await;
    if kept.is_err() {
        kept = spawn_requests::answer(&state.write_pool, &owned, &created.response).await;
    }
    if let Err(error) = kept {
        tracing::warn!(key = %owned.key, %error, "could not keep a launch's answer under its key");
    }
    if let Some(pending) = created.pending {
        let (state, response) = (state.clone(), created.response.clone());
        tokio::spawn(async move { keep_prompt_outcome(&state, response, pending, owned).await });
    }
    Ok(created.response)
}

/// Store the first prompt's outcome with the answer once it is known, so
/// the launch's machine learns it (`lookup`). The key stays held until then.
async fn keep_prompt_outcome(
    state: &McpControlContext,
    response: PeerSpawnResponse,
    pending: PendingPrompt,
    owned: Owned,
) {
    let settled = PeerSpawnResponse {
        dispatch_error: settle(pending).await,
        dispatch_pending: false,
        ..response
    };
    if let Err(error) = spawn_requests::answer(&state.write_pool, &owned, &settled).await {
        // The launch's machine then reads it as interrupted once the key is
        // released: it still learns the prompt was not confirmed.
        tracing::warn!(key = %owned.key, %error, "could not keep a launch's first prompt outcome");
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
