//! The steps of one delivery attempt, in the order that keeps a launch from
//! creating two conversations: ask the machine what it made of the key, find
//! the project there, mark the launch sent, spawn, then record the result
//! under the lease that claimed it.

use super::model::{Delivery, LaunchError, LaunchState};
use super::store::{self, LaunchRow, Lease, Retry};
use super::{attachments, retry};
use crate::domain::mesh::peer_api::refused_with;
use crate::domain::mesh::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use crate::domain::mesh::state::MeshState;
use crate::error::AppError;

/// The other machine, as a delivery talks to it.
#[async_trait::async_trait]
pub(crate) trait PeerSide: Sync {
    /// What it already made of the launch ([`PeerSpawnRequest::lookup`]).
    async fn lookup(&self, row: &LaunchRow) -> Result<PeerSpawnResponse, AppError>;
    /// The project's id there, found by origin or cloned.
    async fn project(&self, row: &LaunchRow) -> Result<i64, AppError>;
    async fn spawn(
        &self,
        row: &LaunchRow,
        request: &PeerSpawnRequest,
    ) -> Result<PeerSpawnResponse, AppError>;
}

/// Every operation uses the same loaded row and the lease that claimed it.
/// An attempt's own errors are recorded on the launch, including a failed
/// send marker. Errors reading cancellation or recording the result go back
/// to the caller, which releases the lease.
pub(super) struct Claimed<'a> {
    pub(super) state: &'a MeshState,
    pub(super) row: LaunchRow,
    pub(super) lease: &'a Lease,
    pub(super) peer: &'a dyn PeerSide,
}

impl Claimed<'_> {
    /// Return only a result that belongs to this attempt. If the lease was
    /// reclaimed, the next holder will recover the same conversation by key.
    pub(super) async fn deliver(&self) -> Result<Delivery, AppError> {
        match self.attempt().await {
            Ok(Some(answer)) => {
                let warning = answer.dispatch_error.as_deref().map(prompt_not_started);
                if !self.delivered(&answer, warning.as_ref()).await? {
                    return Ok(Delivery::NotClaimed);
                }
                Ok(Delivery::Delivered {
                    conversation_uuid: answer.feature_uuid,
                    warning,
                })
            }
            Ok(None) => self.unsent().await,
            Err(mut error) => {
                let retry = retry::after_failure(&self.row, &mut error);
                if !self.failed(&error, retry.as_ref()).await? {
                    self.unsent().await
                } else if retry.is_some() {
                    Ok(Delivery::Retrying(error))
                } else {
                    Ok(Delivery::Failed(error))
                }
            }
        }
    }

    /// Lookup precedes even project resolution: an earlier answer may have
    /// been lost, or the peer may not support idempotent launches at all.
    /// `None`: the launch was cancelled or its lease lost, nothing was sent.
    async fn attempt(&self) -> Result<Option<PeerSpawnResponse>, LaunchError> {
        match self.lookup().await {
            Ok(Some(answer)) => return Ok(self.mark_sent().await?.then_some(answer)),
            Ok(None) => {}
            Err(error) if predates_launches(&error) => return Err(self.upgrade_required()),
            Err(error) => return Err(error),
        }
        let request = self.prepare().await.map_err(launch_error)?;
        if !self.mark_sent().await? {
            return Ok(None);
        }
        self.peer
            .spawn(&self.row, &request)
            .await
            .map(Some)
            .map_err(launch_error)
    }

    /// Only an explicit unknown key (`None`) authorizes preparation.
    async fn lookup(&self) -> Result<Option<PeerSpawnResponse>, LaunchError> {
        match self.peer.lookup(&self.row).await {
            Ok(answer) => Ok(Some(answer)),
            Err(error) if refused_with(&error, "MESH_SPAWN_KEY_UNKNOWN") => Ok(None),
            Err(error) => Err(launch_error(error)),
        }
    }

    /// Resolve or clone the origin and restore the request, including attachments.
    async fn prepare(&self) -> Result<PeerSpawnRequest, AppError> {
        let row = &self.row;
        let project_id = self.peer.project(row).await?;
        Ok(PeerSpawnRequest {
            project_id,
            title: row.title.clone(),
            initial_message: row.prompt.clone(),
            branch: row.branch()?,
            provider: row.provider.clone(),
            model: row.model.clone(),
            thinking_level: row.thinking_level.clone(),
            permission_mode: row.permission_mode.clone(),
            codex_permission_mode: row.access_mode.clone(),
            source_session_uuid: None,
            idempotency_key: Some(row.uuid.clone()),
            attachments: attachments::restore(row.attachments.as_deref()).await?,
            placement: row.placement()?,
            lookup: false,
        })
    }

    async fn mark_sent(&self) -> Result<bool, LaunchError> {
        store::mark_sent(&self.state.write_pool, &self.row.uuid, self.lease)
            .await
            .map_err(launch_error)
    }

    /// `false` when this attempt no longer owns the row.
    async fn delivered(
        &self,
        answer: &PeerSpawnResponse,
        warning: Option<&LaunchError>,
    ) -> Result<bool, AppError> {
        let to = store::DeliveredTo {
            session_uuid: &answer.session_uuid,
            conversation_uuid: answer.feature_uuid.as_deref(),
            warning,
            outcome_pending: answer.dispatch_pending,
        };
        store::delivered(&self.state.write_pool, &self.row.uuid, self.lease, &to).await
    }

    /// `false` when this attempt no longer owns the row.
    async fn failed(&self, error: &LaunchError, retry: Option<&Retry>) -> Result<bool, AppError> {
        let row = &self.row;
        let message = &error.message;
        if retry.is_none_or(|retry| retry.counted) {
            tracing::warn!(
                uuid = %row.uuid, target = %row.target_node_id, code = %error.code,
                retrying = retry.is_some(), "queued launch delivery failed: {message}"
            );
        } else {
            tracing::info!(
                uuid = %row.uuid, target = %row.target_node_id,
                "queued launch waits for its machine to finish syncing: {message}"
            );
        }
        store::attempt_failed(&self.state.write_pool, &row.uuid, self.lease, error, retry).await
    }

    /// A cancellation and an expired lease can both prevent the write.
    async fn unsent(&self) -> Result<Delivery, AppError> {
        let cancelled = store::get(&self.state.read_pool, &self.row.uuid)
            .await?
            .is_some_and(|row| row.state == LaunchState::Cancelled);
        Ok(if cancelled {
            Delivery::Cancelled
        } else {
            Delivery::NotClaimed
        })
    }

    fn upgrade_required(&self) -> LaunchError {
        let row = &self.row;
        let machine = row.target_name.as_deref().unwrap_or(&row.target_node_id);
        LaunchError {
            code: "MESH_PEER_UPGRADE_REQUIRED".into(),
            message: format!(
                "{machine} runs a CadencR too old to take queued launches. Update it, then retry \
                 the launch."
            ),
            details: Some(serde_json::json!({ "node_id": row.target_node_id })),
        }
    }
}

/// The machine refused the launch question as a CadencR that predates
/// queued launches does: as a spawn of no project, without a brief.
fn predates_launches(error: &LaunchError) -> bool {
    if error.code != "MESH_PEER_REFUSED" {
        return false;
    }
    let Some(details) = error.details.as_ref() else {
        return false;
    };
    let code = details["code"].as_str().unwrap_or_default();
    matches!(details["status"].as_u64(), Some(400 | 404 | 405 | 422)) && !code.starts_with("MESH_")
}

pub(super) fn prompt_not_started(message: &str) -> LaunchError {
    LaunchError {
        code: "MESH_LAUNCH_PROMPT_NOT_STARTED".into(),
        message: format!(
            "The conversation exists there, but its first prompt did not start: {message}"
        ),
        details: None,
    }
}

fn launch_error(error: AppError) -> LaunchError {
    LaunchError {
        code: error.code().to_string(),
        message: error.to_string(),
        details: match error {
            AppError::WithPublicDetails { details, .. } => Some(details),
            _ => None,
        },
    }
}

#[cfg(test)]
mod tests {
    use axum::http::StatusCode;
    use serde_json::json;

    use super::*;

    #[test]
    fn a_typed_error_keeps_its_code_and_details() {
        let error = launch_error(
            AppError::coded(
                StatusCode::BAD_GATEWAY,
                "MESH_PEER_CLONE_FAILED",
                "no access",
            )
            .with_public_details(json!({ "clone_error": { "code": "auth_failed" } })),
        );
        assert_eq!(error.code, "MESH_PEER_CLONE_FAILED");
        assert_eq!(error.details.unwrap()["clone_error"]["code"], "auth_failed");
    }
}
