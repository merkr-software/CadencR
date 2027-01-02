//! Sending the agent to repair a commit's checks: recorded first, sent once.

use cadencr_conversations::automatic_prompt::{AutomaticPrompt, Delivery, Opening};
use cadencr_conversations::ws_session::runtime::registry::APP_QUITTING_CODE;
use cadencr_git::forge::follow::FollowedPr;
use uuid::Uuid;

use super::brief::repair_brief;
use super::models::{PrAutopilotReason as Reason, PrAutopilotState as State, Status};
use super::publish::save;
use super::store::{self, Attempt, AttemptStatus, Change, Follow, Settled};
use crate::error::AppError;
use crate::state::SchedulesContext;

/// `agent_message_origins.note` of the message: the frontend says from it who
/// sent the agent back to work.
pub const ORIGIN_NOTE: &str = "pr_autopilot";

pub struct Launch {
    attempt: Attempt,
    prompt: AutomaticPrompt,
}

impl Launch {
    pub fn new(
        follow: &Follow,
        session_id: i64,
        cause: String,
        known: &FollowedPr,
        number: i64,
        opening: Opening,
    ) -> Self {
        let message_uuid = Uuid::new_v4();
        Self {
            attempt: Attempt {
                cause,
                session_id,
                message_uuid: message_uuid.to_string(),
                status: AttemptStatus::Sending,
            },
            prompt: AutomaticPrompt {
                feature_id: follow.feature_id,
                session_id,
                text: repair_brief(&known.pr, &known.ci, number),
                message_uuid,
                origin_note: ORIGIN_NOTE,
                opening,
            },
        }
    }
}

/// Record the attempt, then send it beside the loop: the agent's process can
/// take a while to start.
pub async fn start(
    ctx: &SchedulesContext,
    follow: &Follow,
    claim: Change,
    launch: Launch,
) -> Result<(), AppError> {
    let Launch { attempt, prompt } = launch;
    // Before the row exists: a look that finds it must know who sends it.
    let sending = ctx.pr_autopilots.sending(&attempt.message_uuid);
    if !store::claim(&ctx.write_pool, follow, &claim, &attempt).await? {
        return Ok(());
    }
    tracing::info!(
        follow.feature_id,
        follow.pr_number,
        attempt = claim.attempts,
        cause = %attempt.cause,
        "sending the agent to repair the checks"
    );
    ctx.pr_autopilots
        .announce(follow.feature_id, follow.pr_number, None);
    let (ctx, activation) = (ctx.clone(), follow.activation.clone());
    tokio::spawn(async move {
        let feature_id = prompt.feature_id;
        let sent = deliver(&ctx, prompt).await;
        if let Err(error) = settle(&ctx, feature_id, &activation, &attempt, sent).await {
            tracing::error!(feature_id, %error, "could not record what became of an attempt");
        }
        drop(sending);
        ctx.pr_autopilots.wake.notify_one();
    });
    Ok(())
}

#[cfg(not(test))]
async fn deliver(ctx: &SchedulesContext, prompt: AutomaticPrompt) -> Result<Delivery, AppError> {
    cadencr_conversations::automatic_prompt::send(&ctx.conversations, prompt).await
}

/// Unit tests resolve the providers of this machine: a real send would start
/// the developer's own agent, on their account.
#[cfg(test)]
async fn deliver(ctx: &SchedulesContext, prompt: AutomaticPrompt) -> Result<Delivery, AppError> {
    ctx.pr_autopilots
        .outbox
        .deliver(&ctx.write_pool, prompt)
        .await
}

async fn settle(
    ctx: &SchedulesContext,
    feature_id: i64,
    activation: &str,
    attempt: &Attempt,
    sent: Result<Delivery, AppError>,
) -> Result<(), AppError> {
    let (status, settled) = match sent {
        Ok(Delivery::Taken) => {
            return store::mark_working(&ctx.write_pool, &attempt.message_uuid).await
        }
        // The user was faster. Their turn first; the failure is still there.
        Ok(Delivery::Superseded) => (Status::waiting(Reason::AgentBusy), Settled::Withdrawn),
        // The next start finds the attempt as it was left.
        Err(error) if error.code() == APP_QUITTING_CODE => return Ok(()),
        Err(error) => (
            Status::handed_over(Reason::LaunchFailed).with_detail(error.to_string()),
            Settled::Ended,
        ),
    };
    let Some(follow) = store::get(&ctx.write_pool, feature_id).await? else {
        return Ok(());
    };
    // Turned off and on again, or a new commit took over meanwhile.
    if follow.activation != activation || follow.state != State::Fixing {
        return Ok(());
    }
    let change = Change {
        status,
        attempts: (follow.attempts - 1).max(0),
        head_sha: follow.head_sha.clone(),
        announced: false,
        settled: Some((attempt.message_uuid.clone(), settled)),
    };
    save(ctx, &follow, change).await
}
