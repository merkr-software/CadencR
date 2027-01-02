//! What a follow-up does next, from what is recorded and what is seen. No
//! clock, no network and no database here: the whole state machine is tested
//! as it is.
//!
//! | From | Seen | To |
//! | --- | --- | --- |
//! | any | merged or closed | off |
//! | any | the forge does not answer | as it was, and says so |
//! | watching, waiting | every check done, one red, agent free | fixing |
//! | watching, waiting | the same, agent taken or branch not ready | waiting |
//! | watching, waiting | red again after the last attempt | handed over |
//! | fixing | a new commit | watching |
//! | fixing | turn over, nothing pushed, still red | handed over |
//! | fixing | stopped or rewound by the user | handed over |
//! | fixing | turn failed, or the agent never confirmed | handed over |
//! | fixing | the service died before the message left | watching, attempt not counted |
//! | fixing | cut by a usage limit | waiting, attempt not counted |
//! | any | green, and the forge takes the merge | ready, attempts back to 0 |
//! | handed over | green, or a new commit after a failed try | watching |

use cadencr_git::forge::merging::{same_commit, MergeReadiness, PrMergeStatus, ReviewerDecision};
use cadencr_git::forge::{PrSummary, ReviewState};

use super::models::{PrAutopilotReason as Reason, PrAutopilotState as State, Status, MAX_ATTEMPTS};
use super::store::{Follow, Settled};

/// What the checks of the head commit say, once they stopped moving.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checks {
    None,
    /// Not done. Also a result too fresh to be believed: workflows start one
    /// after the other, and all of the first can be done before the second.
    Running,
    /// One is red, the others are not done. Acting now would send the agent
    /// with half the failures, and cost it one more attempt for the rest.
    Finishing,
    Red,
    Green,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PrSight {
    Unknown(String),
    Known {
        /// Merged or closed.
        over: bool,
        head_sha: String,
        checks: Checks,
    },
}

/// How the attempt under way is doing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AttemptSight {
    /// The service died before its message left: no agent saw it.
    Undelivered,
    /// The agent works on it.
    Working,
    /// It waits for the user's answer.
    AsksUser,
    /// The user stopped it, or took its message back.
    Stopped,
    /// A usage limit cut it.
    LimitReached,
    /// Its turn failed, and nothing resumed it. Without a word when the agent
    /// never confirmed the message.
    Failed(Option<String>),
    /// Its turn is over.
    Finished,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttemptNow {
    /// The commit it was sent to repair.
    pub head_sha: String,
    pub sight: AttemptSight,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Step {
    pub settled: Option<Settled>,
    pub attempts: i64,
    pub then: Then,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Then {
    /// Nothing left to follow.
    TurnOff,
    Become(Status),
    /// Red, never tried: send the agent, if it can be.
    Repair,
    /// Green: ask the forge whether it takes the merge.
    AskMerge,
}

/// `tried`: an attempt already answered this commit's failure.
pub fn next(follow: &Follow, pr: &PrSight, attempt: Option<&AttemptNow>, tried: bool) -> Step {
    if let PrSight::Known { over: true, .. } = pr {
        return step(None, follow.attempts, Then::TurnOff);
    }
    let mut step = match attempt {
        None => step(None, follow.attempts, watch(follow, pr, tried)),
        Some(attempt) => match settle(attempt, pr) {
            Settling::Open(status) => step(None, follow.attempts, Then::Become(status)),
            Settling::HandBack(status) => {
                step(Some(Settled::Ended), follow.attempts, Then::Become(status))
            }
            Settling::Done => step(
                Some(Settled::Ended),
                follow.attempts,
                watch(follow, pr, tried),
            ),
            Settling::Withdrawn(status) => {
                let attempts = (follow.attempts - 1).max(0);
                step(Some(Settled::Withdrawn), attempts, Then::Become(status))
            }
        },
    };
    if step.then == Then::AskMerge {
        // Green checks close the matter: the next failure is a new one.
        step.attempts = 0;
    }
    step
}

fn step(settled: Option<Settled>, attempts: i64, then: Then) -> Step {
    Step {
        settled,
        attempts,
        then,
    }
}

enum Settling {
    Open(Status),
    Done,
    HandBack(Status),
    Withdrawn(Status),
}

fn settle(attempt: &AttemptNow, pr: &PrSight) -> Settling {
    let known = match pr {
        PrSight::Known {
            head_sha, checks, ..
        } => Some((head_sha, *checks)),
        PrSight::Unknown(_) => None,
    };
    // A new commit answers the failure, whoever pushed it and even if the
    // agent is still talking.
    if known.is_some_and(|(head, _)| *head != attempt.head_sha) {
        return Settling::Done;
    }
    match &attempt.sight {
        AttemptSight::Undelivered => Settling::Withdrawn(Status::watching(Reason::ChecksRunning)),
        AttemptSight::LimitReached => Settling::Withdrawn(Status::waiting(Reason::UsageLimit)),
        AttemptSight::Working => Settling::Open(Status::plain(State::Fixing)),
        AttemptSight::AsksUser => Settling::Open(Status::of(State::Fixing, Reason::AgentAsks)),
        AttemptSight::Stopped => Settling::HandBack(Status::handed_over(Reason::UserStopped)),
        AttemptSight::Failed(error) => Settling::HandBack(Status {
            detail: error.clone(),
            ..Status::handed_over(Reason::TurnFailed)
        }),
        AttemptSight::Finished => match known {
            Some((_, Checks::Red)) => Settling::HandBack(Status::handed_over(Reason::NoPush)),
            // Run again and green, or on its way there.
            Some((_, Checks::Green)) => Settling::Done,
            // Nothing says yet what came of it.
            Some(_) | None => Settling::Open(Status::plain(State::Fixing)),
        },
    }
}

fn watch(follow: &Follow, pr: &PrSight, tried: bool) -> Then {
    let (head_sha, checks) = match pr {
        PrSight::Known {
            head_sha, checks, ..
        } => (head_sha, *checks),
        PrSight::Unknown(_) if follow.state == State::HandedOver => {
            return Then::Become(follow.status())
        }
        PrSight::Unknown(why) => {
            return Then::Become(Status::watching(Reason::ForgeUnavailable).with_detail(why))
        }
    };
    if checks == Checks::Green {
        return Then::AskMerge;
    }
    if follow.state == State::HandedOver && !takes_back(follow, head_sha) {
        return Then::Become(follow.status());
    }
    match checks {
        Checks::None => Then::Become(Status::watching(Reason::NoChecks)),
        Checks::Running => Then::Become(Status::watching(Reason::ChecksRunning)),
        Checks::Finishing => Then::Become(Status::watching(Reason::ChecksFinishing)),
        Checks::Red if tried => Then::Become(Status::handed_over(Reason::NoPush)),
        Checks::Red if follow.attempts >= MAX_ATTEMPTS => {
            Then::Become(Status::handed_over(Reason::AttemptsExhausted))
        }
        Checks::Red => Then::Repair,
        Checks::Green => Then::AskMerge,
    }
}

/// A commit pushed after a try that came to nothing puts the follow-up back
/// to work. Not after a Stop or the last attempt: only the user undoes those.
fn takes_back(follow: &Follow, head_sha: &str) -> bool {
    let came_to_nothing = matches!(
        follow.reason,
        Some(Reason::NoPush | Reason::TurnFailed | Reason::LaunchFailed)
    );
    came_to_nothing && follow.head_sha != head_sha
}

/// What the forge knows of a green pull request, no longer a draft, that
/// decides of its merge.
#[derive(Debug)]
pub struct MergeSight<'a> {
    pub pr: &'a PrSummary,
    /// `None`: the forge did not say.
    pub unresolved_threads: Option<u32>,
    pub merge: Result<&'a PrMergeStatus, String>,
}

/// `already`: the follow-up said "ready" of this very commit.
pub fn readiness(sight: &MergeSight<'_>, already: bool) -> Status {
    let ready = Status::plain(State::Ready);
    let status = match &sight.merge {
        Ok(status) => *status,
        Err(why) => return Status::watching(Reason::ForgeUnavailable).with_detail(why.clone()),
    };
    if !same_commit(&status.head_sha, &sight.pr.head_sha) {
        return Status::watching(Reason::ChecksRunning);
    }
    let refused = status
        .approvals
        .reviewers
        .iter()
        .any(|reviewer| reviewer.decision == ReviewerDecision::ChangesRequested);
    if refused
        || sight.pr.review_state == ReviewState::ChangesRequested
        || sight.unresolved_threads.is_some_and(|threads| threads > 0)
    {
        return Status::watching(Reason::Review);
    }
    match status.readiness {
        MergeReadiness::Ready | MergeReadiness::Blocked
            if status.approvals.satisfied == Some(false) =>
        {
            Status::watching(Reason::Approval)
        }
        _ if sight.unresolved_threads.is_none() && says_ready(status.readiness, already) => {
            Status::watching(Reason::ForgeUnavailable)
                .with_detail("Its review threads could not be read")
        }
        MergeReadiness::Ready => ready,
        // The forge computes it again whenever the target moves.
        MergeReadiness::Checking if already => ready,
        MergeReadiness::Checking | MergeReadiness::Closed => {
            Status::watching(Reason::ChecksRunning)
        }
        MergeReadiness::Draft => Status::watching(Reason::Draft),
        MergeReadiness::Conflicts => Status::watching(Reason::Conflicts),
        MergeReadiness::Behind => Status::watching(Reason::Behind),
        MergeReadiness::Blocked => {
            let blocked = Status::watching(Reason::Blocked);
            if status.reasons.is_empty() {
                blocked
            } else {
                blocked.with_detail(status.reasons.join(" · "))
            }
        }
    }
}

fn says_ready(readiness: MergeReadiness, already: bool) -> bool {
    readiness == MergeReadiness::Ready || (already && readiness == MergeReadiness::Checking)
}

/// The user was already told that this very commit is ready.
pub fn already_ready(follow: &Follow, head_sha: &str) -> bool {
    follow.announced && follow.head_sha == head_sha
}

/// Whether the user, once told a pull request is ready, is to be told again
/// the next time it is. A forge that does not answer says nothing against it.
pub fn still_announced(follow: &Follow, status: &Status, head_sha: &str) -> bool {
    if status.state == State::Ready {
        return true;
    }
    already_ready(follow, head_sha) && status.reason == Some(Reason::ForgeUnavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pr_autopilot::test_support::{follow, merge_status, pr};

    const HEAD: &str = "sha-1";

    fn seen(checks: Checks) -> PrSight {
        PrSight::Known {
            over: false,
            head_sha: HEAD.into(),
            checks,
        }
    }

    fn unknown() -> PrSight {
        PrSight::Unknown("Could not reach forge.test".into())
    }

    fn at(state: State, reason: Option<Reason>, attempts: i64) -> Follow {
        Follow {
            state,
            reason,
            attempts,
            ..follow()
        }
    }

    fn attempt(sight: AttemptSight) -> AttemptNow {
        AttemptNow {
            head_sha: HEAD.into(),
            sight,
        }
    }

    fn fixing() -> Follow {
        at(State::Fixing, None, 1)
    }

    fn became(step: Step) -> (State, Option<Reason>) {
        match step.then {
            Then::Become(status) => (status.state, status.reason),
            other => panic!("expected a status, got {other:?}"),
        }
    }

    #[test]
    fn it_waits_for_every_check_before_sending_the_agent() {
        for (checks, reason) in [
            (Checks::None, Reason::NoChecks),
            (Checks::Running, Reason::ChecksRunning),
            (Checks::Finishing, Reason::ChecksFinishing),
        ] {
            let step = next(&follow(), &seen(checks), None, false);
            assert_eq!(became(step), (State::Watching, Some(reason)));
        }
        let step = next(&follow(), &seen(Checks::Red), None, false);
        assert_eq!(step.then, Then::Repair);
    }

    #[test]
    fn the_same_failure_never_sends_the_agent_twice() {
        let step = next(&follow(), &seen(Checks::Red), None, true);
        assert_eq!(became(step), (State::HandedOver, Some(Reason::NoPush)));
    }

    #[test]
    fn it_stops_after_the_last_attempt() {
        let two = at(State::Watching, Some(Reason::ChecksRunning), 2);
        assert_eq!(
            next(&two, &seen(Checks::Red), None, false).then,
            Then::Repair
        );
        let three = Follow { attempts: 3, ..two };
        assert_eq!(
            became(next(&three, &seen(Checks::Red), None, false)),
            (State::HandedOver, Some(Reason::AttemptsExhausted))
        );
    }

    #[test]
    fn green_checks_start_the_count_over() {
        let two = at(State::Watching, Some(Reason::ChecksRunning), 2);
        let step = next(&two, &seen(Checks::Green), None, false);
        assert_eq!((step.then, step.attempts), (Then::AskMerge, 0));
        // Not a result still moving.
        let step = next(&two, &seen(Checks::Running), None, false);
        assert_eq!(step.attempts, 2);
    }

    #[test]
    fn a_new_commit_ends_the_attempt_and_its_checks_are_awaited() {
        let pushed = PrSight::Known {
            over: false,
            head_sha: "sha-2".into(),
            checks: Checks::Running,
        };
        // Even if the agent is still talking.
        let step = next(
            &fixing(),
            &pushed,
            Some(&attempt(AttemptSight::Working)),
            false,
        );
        assert_eq!(step.settled, Some(Settled::Ended));
        assert_eq!(step.attempts, 1);
        assert_eq!(became(step), (State::Watching, Some(Reason::ChecksRunning)));
    }

    #[test]
    fn a_turn_that_pushed_nothing_hands_back() {
        let over = attempt(AttemptSight::Finished);
        let step = next(&fixing(), &seen(Checks::Red), Some(&over), true);
        assert_eq!(step.settled, Some(Settled::Ended));
        assert_eq!(became(step), (State::HandedOver, Some(Reason::NoPush)));

        // A flaky check, run again: green says it, running says nothing yet.
        let step = next(&fixing(), &seen(Checks::Green), Some(&over), true);
        assert_eq!((step.then, step.attempts), (Then::AskMerge, 0));
        let step = next(&fixing(), &seen(Checks::Running), Some(&over), true);
        assert_eq!(step.settled, None);
        assert_eq!(became(step), (State::Fixing, None));
    }

    #[test]
    fn a_stop_or_a_failed_turn_hands_back_whatever_the_forge_says() {
        for sight in [seen(Checks::Red), unknown()] {
            let stopped = attempt(AttemptSight::Stopped);
            let step = next(&fixing(), &sight, Some(&stopped), true);
            assert_eq!(became(step), (State::HandedOver, Some(Reason::UserStopped)));
            let failed = attempt(AttemptSight::Failed(Some("overloaded".into())));
            let step = next(&fixing(), &sight, Some(&failed), true);
            assert_eq!(became(step), (State::HandedOver, Some(Reason::TurnFailed)));
        }
    }

    #[test]
    fn a_limit_or_a_lost_message_does_not_cost_an_attempt() {
        let limited = attempt(AttemptSight::LimitReached);
        let step = next(&fixing(), &seen(Checks::Red), Some(&limited), true);
        assert_eq!((step.settled, step.attempts), (Some(Settled::Withdrawn), 0));
        assert_eq!(became(step), (State::Waiting, Some(Reason::UsageLimit)));

        let lost = attempt(AttemptSight::Undelivered);
        let step = next(&fixing(), &seen(Checks::Red), Some(&lost), true);
        assert_eq!((step.settled, step.attempts), (Some(Settled::Withdrawn), 0));
    }

    #[test]
    fn a_silent_forge_is_neither_red_nor_ready() {
        let ready = at(State::Ready, None, 0);
        for from in [follow(), ready] {
            let step = next(&from, &unknown(), None, false);
            assert_eq!(
                became(step),
                (State::Watching, Some(Reason::ForgeUnavailable))
            );
        }
        // Nor does it take back what was handed over, or end an attempt.
        let handed = at(State::HandedOver, Some(Reason::NoPush), 1);
        assert_eq!(
            became(next(&handed, &unknown(), None, false)),
            (State::HandedOver, Some(Reason::NoPush))
        );
        let over = attempt(AttemptSight::Finished);
        assert_eq!(
            became(next(&fixing(), &unknown(), Some(&over), true)),
            (State::Fixing, None)
        );
    }

    #[test]
    fn a_new_commit_takes_it_back_except_after_a_stop_or_the_last_attempt() {
        let new_commit = PrSight::Known {
            over: false,
            head_sha: "sha-2".into(),
            checks: Checks::Running,
        };
        for (reason, back) in [
            (Reason::NoPush, true),
            (Reason::TurnFailed, true),
            (Reason::LaunchFailed, true),
            (Reason::UserStopped, false),
            (Reason::AttemptsExhausted, false),
        ] {
            let handed = at(State::HandedOver, Some(reason), 1);
            let (state, _) = became(next(&handed, &new_commit, None, false));
            assert_eq!(state == State::Watching, back, "{reason:?}");
            // The same commit changes nothing.
            let (state, _) = became(next(&handed, &seen(Checks::Red), None, true));
            assert_eq!(state, State::HandedOver);
            // Green settles it, whoever repaired it.
            let green = next(&handed, &seen(Checks::Green), None, true);
            assert_eq!(green.then, Then::AskMerge);
        }
    }

    #[test]
    fn a_merged_pull_request_is_no_longer_followed_even_mid_attempt() {
        let merged = PrSight::Known {
            over: true,
            head_sha: HEAD.into(),
            checks: Checks::None,
        };
        let working = attempt(AttemptSight::Working);
        assert_eq!(
            next(&fixing(), &merged, Some(&working), true).then,
            Then::TurnOff
        );
    }

    fn ready_when(readiness_is: MergeReadiness, satisfied: Option<bool>, already: bool) -> Status {
        let pr = pr("0123456789");
        let status = merge_status("0123456789", readiness_is, satisfied);
        let sight = MergeSight {
            pr: &pr,
            unresolved_threads: Some(0),
            merge: Ok(&status),
        };
        readiness(&sight, already)
    }

    #[test]
    fn ready_is_what_the_forge_would_merge() {
        use MergeReadiness::*;
        let reason = |readiness, satisfied, already| {
            let status = ready_when(readiness, satisfied, already);
            (status.state, status.reason)
        };
        assert_eq!(reason(Ready, None, false), (State::Ready, None));
        assert_eq!(reason(Ready, Some(true), false), (State::Ready, None));
        let watching = |reason| (State::Watching, Some(reason));
        assert_eq!(
            reason(Ready, Some(false), false),
            watching(Reason::Approval)
        );
        assert_eq!(
            reason(Blocked, Some(false), false),
            watching(Reason::Approval)
        );
        assert_eq!(reason(Blocked, None, false), watching(Reason::Blocked));
        assert_eq!(reason(Conflicts, None, false), watching(Reason::Conflicts));
        assert_eq!(reason(Behind, None, false), watching(Reason::Behind));
        assert_eq!(reason(Draft, None, false), watching(Reason::Draft));
        // Computed again each time the target moves: not news once told.
        assert_eq!(
            reason(Checking, None, false),
            watching(Reason::ChecksRunning)
        );
        assert_eq!(reason(Checking, None, true), (State::Ready, None));
    }

    #[test]
    fn open_threads_or_another_commit_are_not_ready() {
        let pull = pr("0123456789");
        let status = merge_status("0123456789", MergeReadiness::Ready, None);
        let sight = |unresolved_threads, merge| MergeSight {
            pr: &pull,
            unresolved_threads,
            merge,
        };
        let open = readiness(&sight(Some(2), Ok(&status)), false);
        assert_eq!(open.reason, Some(Reason::Review));
        let moved = merge_status("9876543210", MergeReadiness::Ready, None);
        assert_eq!(
            readiness(&sight(Some(0), Ok(&moved)), false).state,
            State::Watching
        );
        // Bitbucket shortens the commit.
        let short = merge_status("01234567", MergeReadiness::Ready, None);
        assert_eq!(
            readiness(&sight(Some(0), Ok(&short)), false).state,
            State::Ready
        );
        // Threads that could not be read may be open.
        for already in [false, true] {
            let uncounted = readiness(&sight(None, Ok(&status)), already);
            assert_eq!(uncounted.reason, Some(Reason::ForgeUnavailable));
        }
        let lost = readiness(&sight(Some(0), Err("timed out".into())), false);
        assert_eq!(lost.reason, Some(Reason::ForgeUnavailable));
    }

    #[test]
    fn a_silence_of_the_forge_does_not_announce_ready_twice() {
        let told = Follow {
            announced: true,
            ..follow()
        };
        let silent = Status::watching(Reason::ForgeUnavailable);
        assert!(still_announced(&told, &silent, HEAD));
        assert!(!still_announced(
            &told,
            &Status::watching(Reason::Conflicts),
            HEAD
        ));
        assert!(!still_announced(&told, &silent, "sha-2"));
        assert!(!still_announced(&follow(), &silent, HEAD));
    }
}
