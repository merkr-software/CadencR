//! One proposal as its forge last described it, for code that acts on it with
//! nobody in front. It goes through the poller's cache, so what is acted on is
//! what the app shows; unlike the periodic poll it runs with no window open.
//!
//! A forge that did not answer is [`PrReading::Unknown`], never a failure of
//! the checks nor a proposal ready to merge.

mod checkout;

use std::time::Duration;

use super::merging::PrMergeStatus;
use super::poller::unresolved_threads::count_unresolved;
use super::poller::{interval, refresh_feature_coalesced};
use super::pr_lookup::listed_pr;
use super::provider::{CiRollup, CiState, ForgeError, PrState, PrStatusSnapshot, PrSummary};
use super::repository::{feature_forge, FeatureForge, ForgeAccessError};
use crate::state::GitState;

pub use checkout::{pushed_past, read_checkout, Checkout};

/// While a window is visible the poller reads, and a follow-up only steps in
/// when it is late. Otherwise it asks a little early: a tick that comes a
/// moment too soon would wait for the next one.
const MARGIN: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FollowedPr {
    pub pr: PrSummary,
    pub ci: CiRollup,
    /// Review threads still open. Counted once the checks are green; `None`
    /// then means that the forge did not say.
    pub unresolved_threads: Option<u32>,
    /// Its branch is the one checked out in the conversation.
    pub is_current: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PrReading {
    Known(Box<FollowedPr>),
    Unknown(String),
}

/// Proposal `number` of a conversation, read again when what is known of it
/// has aged. `fresh` asks the forge whatever its age. `None` when the
/// conversation does not list it: its branch is no longer one of the
/// conversation's, or has a newer proposal since.
pub async fn read_pr(
    state: &GitState,
    feature_id: i64,
    number: u64,
    fresh: bool,
) -> Option<PrReading> {
    let stale_ms = if fresh {
        0
    } else {
        stale_ms(state, feature_id, number).await
    };
    if !state.forge_status.is_fresh(feature_id, stale_ms).await {
        if let Err(error) = refresh_feature_coalesced(state, feature_id, stale_ms).await {
            return Some(PrReading::Unknown(error.to_string()));
        }
    }
    let Some(snapshot) = state.forge_status.get(feature_id).await else {
        return Some(PrReading::Unknown(
            "The pull request could not be read".into(),
        ));
    };
    from_snapshot(&snapshot, number)
}

/// What the forge says of merging `pr`: approvals, conflicts, protections.
pub async fn read_merge_status(
    state: &GitState,
    feature_id: i64,
    pr: &PrSummary,
) -> Result<PrMergeStatus, String> {
    let forge = forge(state, feature_id).await?;
    forge
        .provider
        .merge_status(&forge.context, pr)
        .await
        .map_err(|error| error.to_string())
}

/// The age past which what is known of the proposal is read again.
async fn stale_ms(state: &GitState, feature_id: i64, number: u64) -> i64 {
    let snapshot = state.forge_status.get(feature_id).await;
    let ci = snapshot
        .as_ref()
        .and_then(|snapshot| listed_pr(snapshot, number)?.ci);
    let running = ci.is_some_and(|ci| {
        let mut checks = ci.checks.iter();
        checks.any(|check| check.state == CiState::Running)
    });
    let polled = state.forge_activity.has_visible_clients().await;
    let age = |kind| {
        let interval = interval(kind, running);
        let age = if polled {
            interval + MARGIN
        } else {
            interval.saturating_sub(MARGIN)
        };
        i64::try_from(age.as_millis()).unwrap_or(i64::MAX)
    };
    // Finding out which forge it is runs git: only when it can change something.
    let usual = age(None);
    if state.forge_status.is_fresh(feature_id, usual).await {
        return usual;
    }
    let forge = forge(state, feature_id).await;
    age(forge.ok().map(|forge| forge.kind))
}

/// `None` when the snapshot answers for the conversation but does not hold
/// this proposal.
fn from_snapshot(snapshot: &PrStatusSnapshot, number: u64) -> Option<PrReading> {
    let unknown = || {
        let reason = snapshot.error.clone();
        PrReading::Unknown(reason.unwrap_or_else(|| "Its checks could not be read".into()))
    };
    if snapshot.unreachable {
        return Some(unknown());
    }
    let Some(listed) = listed_pr(snapshot, number) else {
        // An error may be what emptied the snapshot.
        return snapshot.error.is_some().then(unknown);
    };
    if listed.is_current && snapshot.error.is_some() {
        return Some(unknown());
    }
    let ci = match listed.ci {
        Some(ci) => ci.clone(),
        // A merged proposal is not asked for its checks.
        None if listed.pr.state.is_closed() => CiRollup::from_checks(Vec::new()),
        None => return Some(unknown()),
    };
    Some(PrReading::Known(Box::new(FollowedPr {
        pr: listed.pr.clone(),
        ci,
        unresolved_threads: listed.unresolved_threads,
        is_current: listed.is_current,
    })))
}

/// A proposal the conversation does not list, asked to the forge each time:
/// the caller remembers the answer.
pub async fn read_unlisted_pr(state: &GitState, feature_id: i64, number: u64) -> PrReading {
    let read = async {
        let forge = forge(state, feature_id).await?;
        let (provider, context) = (forge.provider, &forge.context);
        let explain = |error: ForgeError| error.to_string();
        let pr = provider.get_pr(context, number).await.map_err(explain)?;
        let ci = if pr.state.is_closed() {
            CiRollup::from_checks(Vec::new())
        } else {
            provider.ci_rollup(context, &pr).await.map_err(explain)?
        };
        let unresolved_threads = if ci.state == CiState::Passing && pr.state != PrState::Draft {
            let threads = provider.comments(context, number).await.map_err(explain)?;
            Some(count_unresolved(&threads))
        } else {
            None
        };
        Ok::<_, String>(FollowedPr {
            pr,
            ci,
            unresolved_threads,
            is_current: false,
        })
    };
    match read.await {
        Ok(followed) => PrReading::Known(Box::new(followed)),
        Err(reason) => PrReading::Unknown(reason),
    }
}

async fn forge(state: &GitState, feature_id: i64) -> Result<FeatureForge, String> {
    feature_forge(state, feature_id)
        .await
        .map_err(|error| match error {
            ForgeAccessError::Forge(error) => error.to_string(),
            ForgeAccessError::App(error) => error.to_string(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::provider::{BranchPr, CiCheck};
    use crate::forge::test_support;

    fn pr(number: u64, state: PrState) -> PrSummary {
        PrSummary {
            state,
            ..test_support::pr(number)
        }
    }

    fn failing() -> CiRollup {
        CiRollup::from_checks(vec![CiCheck {
            name: "unit".into(),
            state: CiState::Failing,
            url: None,
        }])
    }

    fn snapshot() -> PrStatusSnapshot {
        PrStatusSnapshot {
            pr: Some(pr(1, PrState::Open)),
            ci: Some(failing()),
            other_prs: vec![BranchPr {
                branch: "branch-2".into(),
                pr: pr(2, PrState::Open),
                ci: None,
                unresolved_threads: None,
            }],
            ..PrStatusSnapshot::unpolled(1, None, false)
        }
    }

    fn known(reading: Option<PrReading>) -> FollowedPr {
        match reading {
            Some(PrReading::Known(followed)) => *followed,
            other => panic!("expected a known proposal, got {other:?}"),
        }
    }

    #[test]
    fn a_forge_without_an_answer_is_never_a_red_ci() {
        // Kept from the last answer, and shown as such: not to act upon.
        let lost = snapshot().kept_while_unreachable("Could not reach forge.test".into());
        assert_eq!(
            from_snapshot(&lost, 1),
            Some(PrReading::Unknown("Could not reach forge.test".into()))
        );
        // A revoked token empties the snapshot.
        let revoked = PrStatusSnapshot::unpolled(1, Some("Token rejected".into()), true);
        assert_eq!(
            from_snapshot(&revoked, 1),
            Some(PrReading::Unknown("Token rejected".into()))
        );
        // Checks that could not be read are not "no checks".
        assert!(matches!(
            from_snapshot(&snapshot(), 2),
            Some(PrReading::Unknown(_))
        ));
    }

    #[test]
    fn a_known_proposal_comes_with_its_own_checks() {
        let followed = known(from_snapshot(&snapshot(), 1));
        assert!(followed.is_current);
        assert_eq!(followed.ci.state, CiState::Failing);

        let mut other = snapshot();
        other.other_prs[0].ci = Some(CiRollup::from_checks(Vec::new()));
        let followed = known(from_snapshot(&other, 2));
        assert!(!followed.is_current);
        assert_eq!(followed.ci.state, CiState::None);
    }

    #[test]
    fn a_merged_proposal_is_known_without_checks() {
        let mut merged = snapshot();
        merged.pr = Some(pr(1, PrState::Merged));
        merged.ci = None;
        let followed = known(from_snapshot(&merged, 1));
        assert_eq!(followed.pr.state, PrState::Merged);
        assert_eq!(from_snapshot(&merged, 9), None);
    }
}
