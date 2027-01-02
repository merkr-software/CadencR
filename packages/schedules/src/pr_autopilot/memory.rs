//! What the engine remembers between two looks. None of it has to survive a
//! restart: everything here only makes it wait a little longer.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::Duration;

use cadencr_git::forge::follow::{FollowedPr, PrReading};
use cadencr_git::forge::{CiRollup, CiState, ReviewState};
use tokio::time::Instant;

use super::decide::Checks;
use super::models::{PrAutopilotReason as Reason, Status};

/// How long a result has to hold before it is acted upon: a workflow can
/// start once another is over, and the forge lists it a moment later.
pub const SETTLE: Duration = Duration::from_secs(20);
/// A check that never ends (a deployment waiting for someone, a dead runner)
/// must not hide a failure for ever.
pub const STUCK: Duration = Duration::from_secs(20 * 60);
/// The user is writing while their draft changed this recently.
pub const TYPING: Duration = Duration::from_secs(60);
/// A forge shows a push within seconds. Past this, the branch was moved back
/// from elsewhere, and what this machine pushed says nothing any more.
pub const PUSH_SHOWN: Duration = Duration::from_secs(10 * 60);
/// What the forge says of a merge is asked again this often while it makes up
/// its mind, or when it did not answer.
pub const MERGE_AGE: Duration = Duration::from_secs(55);
/// The same once it has an answer. It can take several requests, and a pull
/// request stays ready, or waits for an approval, for days.
pub const MERGE_SETTLED_AGE: Duration = Duration::from_secs(115);
/// A pull request the conversation no longer lists is asked for on its own,
/// which no other reading pays for.
pub const UNLISTED_AGE: Duration = Duration::from_secs(115);

#[derive(Default)]
pub struct FollowMemory {
    checks: Option<Since<u64>>,
    failing: Option<Since<String>>,
    draft: Option<Since<u64>>,
    /// The attempt whose turn was seen over, and since when.
    idle: Option<Since<String>>,
    /// The attempt whose end had the forge asked again.
    asked_after: Option<String>,
    /// The commit this machine pushed past, and since when that is known.
    pushed_past: Option<Since<String>>,
    merge: Option<(Since<MergeCase>, Status)>,
    unlisted: Option<(Instant, PrReading)>,
}

/// What an answer about the merge was given for: another commit, a review or a
/// thread calls for a new one.
#[derive(PartialEq)]
struct MergeCase {
    head_sha: String,
    review: ReviewState,
    unresolved_threads: Option<u32>,
}

impl From<&FollowedPr> for MergeCase {
    fn from(known: &FollowedPr) -> Self {
        Self {
            head_sha: known.pr.head_sha.clone(),
            review: known.pr.review_state,
            unresolved_threads: known.unresolved_threads,
        }
    }
}

struct Since<T> {
    value: T,
    at: Instant,
}

/// How long `value` has been the one seen, starting the count when it is new.
fn held<T: PartialEq>(slot: &mut Option<Since<T>>, value: T) -> Duration {
    match slot {
        Some(since) if since.value == value => since.at.elapsed(),
        _ => {
            *slot = Some(Since {
                value,
                at: Instant::now(),
            });
            Duration::ZERO
        }
    }
}

impl FollowMemory {
    /// `believed`: this commit's green was already acted upon.
    pub fn checks(&mut self, head_sha: &str, ci: &CiRollup, believed: bool) -> Checks {
        let mut hasher = DefaultHasher::new();
        head_sha.hash(&mut hasher);
        let mut seen = ci
            .checks
            .iter()
            .map(|check| (check.name.as_str(), check.state as u8))
            .collect::<Vec<_>>();
        seen.sort_unstable();
        seen.hash(&mut hasher);
        let settled = held(&mut self.checks, hasher.finish()) >= SETTLE;
        let failing_for = if ci.state == CiState::Failing {
            held(&mut self.failing, head_sha.to_string())
        } else {
            self.failing = None;
            Duration::ZERO
        };
        let running = ci
            .checks
            .iter()
            .any(|check| check.state == CiState::Running);
        match ci.state {
            CiState::None => Checks::None,
            CiState::Running => Checks::Running,
            CiState::Failing if running && failing_for < STUCK => Checks::Finishing,
            CiState::Failing if settled || running => Checks::Red,
            CiState::Failing => Checks::Finishing,
            CiState::Passing if settled || believed => Checks::Green,
            CiState::Passing => Checks::Running,
        }
    }

    /// Whether the user is writing. A draft found as it is on the first look
    /// may have been typed a second ago.
    pub fn typing(&mut self, draft: &str) -> bool {
        let mut hasher = DefaultHasher::new();
        draft.hash(&mut hasher);
        held(&mut self.draft, hasher.finish()) < TYPING && !draft.is_empty()
    }

    /// How long the turn of this attempt has been over.
    pub fn idle(&mut self, message_uuid: &str) -> Duration {
        held(&mut self.idle, message_uuid.to_string())
    }

    /// True once per attempt: what it pushed has to be read, not what was read
    /// before.
    pub fn asks_after(&mut self, message_uuid: &str) -> bool {
        let first = self.asked_after.as_deref() != Some(message_uuid);
        self.asked_after = Some(message_uuid.to_string());
        first
    }

    /// Whether a push past this commit can still be on its way to the forge.
    pub fn awaits_push(&mut self, head_sha: &str) -> bool {
        held(&mut self.pushed_past, head_sha.to_string()) < PUSH_SHOWN
    }

    pub fn busy(&mut self) {
        self.idle = None;
    }

    /// What was last said of merging this pull request, unless it has aged.
    pub fn merge(&self, known: &FollowedPr) -> Option<Status> {
        let (since, status) = self.merge.as_ref()?;
        let unsettled = matches!(
            status.reason,
            Some(Reason::ChecksRunning | Reason::ForgeUnavailable)
        );
        let age = if unsettled {
            MERGE_AGE
        } else {
            MERGE_SETTLED_AGE
        };
        (since.value == known.into() && since.at.elapsed() < age).then(|| status.clone())
    }

    pub fn remember_merge(&mut self, known: &FollowedPr, status: &Status) {
        let since = Since {
            value: known.into(),
            at: Instant::now(),
        };
        self.merge = Some((since, status.clone()));
    }

    /// What was last read of a pull request the conversation does not list.
    pub fn unlisted(&self) -> Option<PrReading> {
        let (at, reading) = self.unlisted.as_ref()?;
        (at.elapsed() < UNLISTED_AGE).then(|| reading.clone())
    }

    pub fn remember_unlisted(&mut self, reading: &PrReading) {
        self.unlisted = Some((Instant::now(), reading.clone()));
    }
}

#[cfg(test)]
mod tests {
    use cadencr_git::forge::CiCheck;
    use tokio::time::advance;

    use super::*;
    use crate::pr_autopilot::test_support::{check, followed, red};

    fn ci(checks: Vec<CiCheck>) -> CiRollup {
        CiRollup::from_checks(checks)
    }

    #[tokio::test(start_paused = true)]
    async fn a_result_has_to_hold_before_it_is_believed() {
        let mut memory = FollowMemory::default();
        assert_eq!(memory.checks("a", &red("unit"), false), Checks::Finishing);
        advance(SETTLE).await;
        assert_eq!(memory.checks("a", &red("unit"), false), Checks::Red);
        // Another commit, or one more check, starts the wait over.
        assert_eq!(memory.checks("b", &red("unit"), false), Checks::Finishing);

        let green = ci(vec![check("unit", CiState::Passing)]);
        assert_eq!(memory.checks("b", &green, false), Checks::Running);
        // Told already: a restart must not take it back.
        assert_eq!(memory.checks("b", &green, true), Checks::Green);
        advance(SETTLE).await;
        assert_eq!(memory.checks("b", &green, false), Checks::Green);
        assert_eq!(memory.checks("b", &ci(Vec::new()), false), Checks::None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_check_that_never_ends_does_not_hide_a_failure_for_ever() {
        let mut memory = FollowMemory::default();
        let mixed = ci(vec![
            check("unit", CiState::Failing),
            check("deploy", CiState::Running),
        ]);
        assert_eq!(memory.checks("a", &mixed, false), Checks::Finishing);
        advance(STUCK - Duration::from_secs(1)).await;
        assert_eq!(memory.checks("a", &mixed, false), Checks::Finishing);
        advance(Duration::from_secs(1)).await;
        assert_eq!(memory.checks("a", &mixed, false), Checks::Red);
    }

    #[tokio::test(start_paused = true)]
    async fn a_draft_left_alone_is_not_someone_typing() {
        let mut memory = FollowMemory::default();
        assert!(!memory.typing(""));
        assert!(memory.typing("fix the"));
        advance(TYPING / 2).await;
        assert!(memory.typing("fix the build"));
        advance(TYPING).await;
        assert!(!memory.typing("fix the build"));
        // Sent, or erased.
        assert!(!memory.typing(""));
    }
    #[tokio::test(start_paused = true)]
    async fn a_settled_merge_is_asked_again_less_often_unless_a_review_comes() {
        let mut memory = FollowMemory::default();
        let known = followed("a", ci(Vec::new()));
        memory.remember_merge(&known, &Status::watching(Reason::ChecksRunning));
        advance(MERGE_AGE).await;
        assert_eq!(memory.merge(&known), None);

        let approval = Status::watching(Reason::Approval);
        memory.remember_merge(&known, &approval);
        advance(MERGE_AGE).await;
        assert_eq!(memory.merge(&known), Some(approval));
        let mut approved = known.clone();
        approved.pr.review_state = ReviewState::Approved;
        assert_eq!(memory.merge(&approved), None);
        advance(MERGE_SETTLED_AGE).await;
        assert_eq!(memory.merge(&known), None);
    }
}
