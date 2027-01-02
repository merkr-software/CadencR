//! Reading what `decide` decides from: the conversation, its working copy and
//! the attempt under way.

use std::time::Duration;

use sqlx::SqlitePool;

use cadencr_conversations::automatic_prompt::{
    has_background_work, occupied, trace, Occupied, Trace, TurnTrace,
};
use cadencr_git::forge::follow::{read_checkout, Checkout};

use super::decide::AttemptSight;
use super::memory::FollowMemory;
use super::models::PrAutopilotReason as Reason;
use super::store::{Attempt, AttemptStatus, Follow};
use crate::error::AppError;
use crate::quotas::pauses;
use crate::state::SchedulesContext;

/// A turn reads as over between the answer and what the agent starts next.
const TURN_OVER: Duration = Duration::from_secs(20);
/// CadencR resumes a turn the provider cut, after a wait that doubles.
const TURN_FAILED: Duration = Duration::from_secs(90);
/// Work left running can be the push itself, or a server that never ends.
const BACKGROUND_WORK: Duration = Duration::from_secs(10 * 60);

/// How the attempt is doing. `sending`: this process is delivering it.
pub async fn attempt(
    ctx: &SchedulesContext,
    follow: &Follow,
    attempt: &Attempt,
    sending: bool,
    memory: &mut FollowMemory,
) -> Result<AttemptSight, AppError> {
    if sending {
        return Ok(AttemptSight::Working);
    }
    let pool = &ctx.write_pool;
    let session_id = attempt.session_id;
    // Once it left, it is never sent a second time, whatever came of it: an
    // agent that dies on every start would be sent for ever.
    let left = attempt.status != AttemptStatus::Sending;
    let turn = match trace(pool, session_id, &attempt.message_uuid).await? {
        Trace::Present(turn) => turn,
        // The user rewound past it, and its turn went with it.
        Trace::Absent if left => return Ok(AttemptSight::Stopped),
        Trace::Absent => return Ok(AttemptSight::Undelivered),
    };
    if turn.stopped {
        return Ok(AttemptSight::Stopped);
    }
    match occupied(&ctx.conversations, session_id).await? {
        Some(Occupied::AsksUser) => {
            memory.busy();
            return Ok(AttemptSight::AsksUser);
        }
        // A message of the user's behind it: they carry on with it.
        Some(Occupied::Working | Occupied::Queue) => {
            memory.busy();
            return Ok(AttemptSight::Working);
        }
        None if turn.silent && !left => return Ok(AttemptSight::Undelivered),
        None => {}
    }
    if pauses::holds(pool, follow.feature_id).await? {
        return Ok(AttemptSight::LimitReached);
    }
    came_of(pool, attempt, turn, memory).await
}

/// What came of a turn that no longer runs, once nothing can still follow it.
async fn came_of(
    pool: &SqlitePool,
    attempt: &Attempt,
    turn: TurnTrace,
    memory: &mut FollowMemory,
) -> Result<AttemptSight, AppError> {
    let idle = memory.idle(&attempt.message_uuid);
    let failed = turn.error.is_some() || turn.silent;
    let owed = if failed {
        TURN_FAILED
    } else if has_background_work(pool, attempt.session_id).await? {
        BACKGROUND_WORK
    } else {
        TURN_OVER
    };
    if idle < owed {
        return Ok(AttemptSight::Working);
    }
    Ok(if failed {
        AttemptSight::Failed(turn.error)
    } else {
        AttemptSight::Finished
    })
}

/// What keeps the agent from being sent on this commit, if anything.
pub async fn hold(
    ctx: &SchedulesContext,
    follow: &Follow,
    session_id: i64,
    head_sha: &str,
    typing: bool,
) -> Result<Option<Reason>, AppError> {
    let git = &ctx.projects.git;
    match read_checkout(git, follow.feature_id, &follow.branch, head_sha).await? {
        Checkout::Elsewhere => return Ok(Some(Reason::OtherBranch)),
        Checkout::OnBranch { unpushed: true } => return Ok(Some(Reason::UnpushedCommits)),
        Checkout::OnBranch { unpushed: false } => {}
    }
    if pauses::holds(&ctx.write_pool, follow.feature_id).await? {
        return Ok(Some(Reason::UsageLimit));
    }
    let taken = occupied(&ctx.conversations, session_id).await?;
    Ok(match taken {
        Some(Occupied::AsksUser) => Some(Reason::AgentAsks),
        Some(Occupied::Working) => Some(Reason::AgentBusy),
        Some(Occupied::Queue) => Some(Reason::QueuedMessages),
        None => typing.then_some(Reason::UserTyping),
    })
}

/// What the user has in the composer.
pub async fn draft(pool: &SqlitePool, feature_id: i64) -> Result<String, AppError> {
    let draft: Option<String> =
        sqlx::query_scalar("SELECT value FROM feature_settings WHERE feature_id = ? AND key = ?")
            .bind(feature_id)
            .bind(cadencr_base::settings_allowlist::DRAFT_PROMPT_KEY)
            .fetch_optional(pool)
            .await?;
    Ok(draft.unwrap_or_default())
}
