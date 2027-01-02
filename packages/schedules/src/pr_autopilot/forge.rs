//! What the forge says of a followed pull request, asked no more often than it
//! has to be.

use cadencr_git::forge::follow::PrReading;

use super::memory::FollowMemory;
use super::store::Follow;
use crate::state::SchedulesContext;

#[cfg(test)]
pub use super::test_support::source::merge_status;
#[cfg(not(test))]
pub use source::merge_status;

#[cfg(test)]
use super::test_support::source;

/// `fresh` asks again whatever the age of what is known.
pub async fn read(
    ctx: &SchedulesContext,
    follow: &Follow,
    memory: &mut FollowMemory,
    fresh: bool,
) -> PrReading {
    if let Some(reading) = source::listed(ctx, follow, fresh).await {
        return reading;
    }
    if let Some(reading) = memory.unlisted().filter(|_| !fresh) {
        return reading;
    }
    let reading = source::unlisted(ctx, follow).await;
    memory.remember_unlisted(&reading);
    reading
}

#[cfg(not(test))]
mod source {
    use cadencr_git::forge::follow::{
        read_merge_status, read_pr, read_unlisted_pr, FollowedPr, PrReading,
    };
    use cadencr_git::forge::merging::PrMergeStatus;

    use super::{Follow, SchedulesContext};

    pub async fn listed(ctx: &SchedulesContext, follow: &Follow, fresh: bool) -> Option<PrReading> {
        read_pr(&ctx.projects.git, follow.feature_id, follow.number(), fresh).await
    }

    pub async fn unlisted(ctx: &SchedulesContext, follow: &Follow) -> PrReading {
        read_unlisted_pr(&ctx.projects.git, follow.feature_id, follow.number()).await
    }

    pub async fn merge_status(
        ctx: &SchedulesContext,
        follow: &Follow,
        known: &FollowedPr,
    ) -> Result<PrMergeStatus, String> {
        read_merge_status(&ctx.projects.git, follow.feature_id, &known.pr).await
    }
}
