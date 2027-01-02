//! Writing what a follow-up became, and telling whom it concerns.

use super::models::{
    PrAutopilotNotice, PrAutopilotReason as Reason, PrAutopilotState as State, Status,
};
use super::store::{self, Change, Follow};
use crate::error::AppError;
use crate::state::SchedulesContext;

/// Write a step, and tell the clients what it changed.
pub(super) async fn save(
    ctx: &SchedulesContext,
    follow: &Follow,
    change: Change,
) -> Result<(), AppError> {
    let same_status = change.status == follow.status()
        && change.attempts == follow.attempts
        && change.settled.is_none();
    if same_status && change.head_sha == follow.head_sha && change.announced == follow.announced {
        return Ok(());
    }
    if !store::apply(&ctx.write_pool, follow, &change).await? || same_status {
        return Ok(());
    }
    let notice = notice(follow, &change.status);
    ctx.pr_autopilots
        .announce(follow.feature_id, follow.pr_number, notice);
    Ok(())
}

/// What is worth interrupting the user for. The end of the agent's turn
/// already tells them about an attempt that came to nothing.
fn notice(follow: &Follow, status: &Status) -> Option<PrAutopilotNotice> {
    match (status.state, status.reason) {
        (State::Ready, _) => (!follow.announced).then_some(PrAutopilotNotice::Ready),
        (State::HandedOver, Some(Reason::AttemptsExhausted | Reason::LaunchFailed)) => {
            (follow.state != State::HandedOver).then_some(PrAutopilotNotice::HandedOver)
        }
        _ => None,
    }
}
