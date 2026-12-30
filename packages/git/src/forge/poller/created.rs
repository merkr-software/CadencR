//! A proposal opened from the app, shown and remembered at once: the next
//! poll may be a minute away, and a forge can take a while to list it.

use tracing::warn;

use super::group::{publish_all, Publication};
use super::resolve_ticket;
use crate::forge::provider::{PrStatusSnapshot, PrSummary};
use crate::linked_branches::{self, BranchOrigin, BranchRef};
use crate::refs::normalize_branch_identity;
use crate::service::recorded_feature_branch;
use crate::state::GitState;

pub async fn publish_created_pr(state: &GitState, feature_id: i64, pr: &PrSummary) {
    remember(state, feature_id, pr).await;
    // Drawn now that the proposal exists: a poll that listed the open ones
    // before is older, and leaves this feature alone.
    let ticket = resolve_ticket(state);
    let mut order = state.forge_status.publish_order.lock().await;
    if !order.admit_feature(feature_id, ticket, false) {
        return;
    }
    let mut snapshot = PrStatusSnapshot::unpolled(feature_id, None, false);
    if let Some(known) = state.forge_status.get(feature_id).await {
        // Asking for a proposal that is already followed keeps its checks.
        if known.pr.as_ref().map(|known| known.number) == Some(pr.number) {
            snapshot.ci = known.ci;
            snapshot.unresolved_threads = known.unresolved_threads;
        }
        snapshot.other_prs = known.other_prs;
        snapshot
            .other_prs
            .retain(|other| normalize_branch_identity(&other.branch) != pr.source_branch);
    }
    snapshot.pr = Some(pr.clone());
    let publication = Publication::of_branch(snapshot, pr.source_branch.clone());
    publish_all(state, vec![publication]).await;
}

/// Store the proposal on its branch, linking the branch when the conversation
/// only followed it: opening its proposal makes it one of its own.
async fn remember(state: &GitState, feature_id: i64, pr: &PrSummary) {
    let Ok(number) = i64::try_from(pr.number) else {
        return;
    };
    let saved = async {
        let recorded = recorded_feature_branch(&state.read_pool, feature_id).await?;
        let origin = if recorded.as_deref() == Some(pr.source_branch.as_str()) {
            BranchOrigin::Provisioned
        } else {
            BranchOrigin::Manual
        };
        let key = BranchRef {
            feature_id,
            branch: &pr.source_branch,
        };
        linked_branches::repository::save_pr(&state.write_pool, key, origin, number, pr.state).await
    };
    if let Err(error) = saved.await {
        warn!(feature_id, %error, "remembering the opened proposal failed");
    }
}
