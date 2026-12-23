//! Delivery policy for one leased mesh launch.

mod retry;

use cadencr_mesh_delivery_api::{Attempt, Delivery, LaunchError, Receipt};
pub use retry::{is_transient, retry_at};

/// Return only a result that belongs to this attempt. If the lease was
/// reclaimed, the next holder will recover the same conversation by key.
pub async fn deliver_claimed<A: Attempt>(state: &A) -> Result<Delivery, A::Error> {
    let settled = match attempt(state).await {
        Ok(Some(receipt)) => {
            if !state.delivered(&receipt).await? {
                return Ok(Delivery::NotClaimed);
            }
            Delivery::Delivered {
                conversation_uuid: receipt.conversation_uuid,
                warning: receipt.warning,
            }
        }
        Ok(None) => unsent(state).await?,
        Err(mut error) => {
            let retry = retry::after_failure(state.history(), &mut error);
            if !state.failed(&error, retry.as_ref()).await? {
                unsent(state).await?
            } else if retry.is_some() {
                Delivery::Retrying(error)
            } else {
                Delivery::Failed(error)
            }
        }
    };
    Ok(settled)
}

/// Lookup precedes even project resolution: an earlier answer may have
/// been lost, or the peer may not support idempotent launches at all.
async fn attempt(state: &impl Attempt) -> Result<Option<Receipt>, LaunchError> {
    match state.lookup().await {
        Ok(Some(answer)) => return Ok(state.mark_sent().await?.then_some(answer)),
        Ok(None) => {}
        Err(error) if predates_launches(&error) => return Err(state.upgrade_required()),
        Err(error) => return Err(error),
    }
    let request = state.prepare().await?;
    if !state.mark_sent().await? {
        return Ok(None);
    }
    state.spawn(request).await.map(Some)
}

/// A cancellation and an expired lease can both prevent the write.
async fn unsent<A: Attempt>(state: &A) -> Result<Delivery, A::Error> {
    Ok(if state.cancelled().await? {
        Delivery::Cancelled
    } else {
        Delivery::NotClaimed
    })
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
