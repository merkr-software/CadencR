//! In what order the cleanup steps may run: what each one waits for, and
//! whose consent it runs under.

use super::journal::PlannedStep;
use super::{StepName, StepOutcome, StepStatus};
use crate::workflow::worktree_lifecycle::{
    RemovalConsent, DESTROY_SCRIPT_FAILED, DIRTY_WORKTREE, EXTERNAL_WORKTREE,
};

pub(super) const WAITING_FOR_WORKTREE: &str = "waiting for the worktree removal";
const WAITING_FOR_DESTROY_COMMANDS: &str = "waiting for the destroy commands";
/// The destroy commands wait while the worktree's removal is not confirmed:
/// they run only for a removal that will happen.
pub(super) const WAITING_FOR_CONFIRMATION: &str =
    "waiting for you to confirm removing the worktree";

pub(super) enum Waiting {
    No,
    On(&'static str),
    /// A worktree refused for want of a consent keeps saying so while the
    /// destroy commands wait for that confirmation (and only then: a refusal
    /// the user has since made moot by committing gives way).
    KeepsItsBlock,
}

/// What `step` waits for before it can run. git refuses to delete a branch
/// still checked out in its worktree, and the worktree goes only once its
/// destroy commands are through.
pub(super) fn waiting_on(planned: &[PlannedStep], step: StepName) -> Waiting {
    let unsettled = |name| {
        planned
            .iter()
            .any(|planned| planned.step == name && !planned.outcome.status.is_settled())
    };
    match step {
        StepName::Branch if unsettled(StepName::Worktree) => Waiting::On(WAITING_FOR_WORKTREE),
        StepName::Worktree if unsettled(StepName::DestroyCommands) => {
            let step = |name| position(planned, name).map(|index| &planned[index]);
            let refused = step(StepName::Worktree)
                .is_some_and(|worktree| !worktree.force && is_unconfirmed(&worktree.outcome));
            let waiting_for_confirmation = step(StepName::DestroyCommands).is_some_and(|destroy| {
                destroy.outcome.status == StepStatus::Pending
                    && destroy.outcome.reason.as_deref() == Some(WAITING_FOR_CONFIRMATION)
            });
            if refused && waiting_for_confirmation {
                Waiting::KeepsItsBlock
            } else {
                Waiting::On(WAITING_FOR_DESTROY_COMMANDS)
            }
        }
        _ => Waiting::No,
    }
}

/// What `step` runs under. The destroy commands run for the worktree
/// removal: they go past its changes only when the user confirmed losing
/// them, and past a worktree the user made only with that consent too. The removal skips the commands only when they had a step of their
/// own (a plan made before they existed runs them with the removal).
pub(super) fn consent_of(planned: &[PlannedStep], step: StepName) -> RemovalConsent {
    let owner = match step {
        StepName::DestroyCommands => StepName::Worktree,
        step => step,
    };
    RemovalConsent {
        force: position(planned, owner).is_some_and(|index| planned[index].force),
        skip_destroy_commands: step == StepName::Worktree
            && position(planned, StepName::DestroyCommands).is_some(),
    }
}

/// The destroy step refused a worktree whose removal takes a consent.
pub(super) fn unconfirmed_removal(step: StepName, outcome: &StepOutcome) -> Option<StepOutcome> {
    (step == StepName::DestroyCommands && is_unconfirmed(outcome)).then(|| outcome.clone())
}

fn is_unconfirmed(outcome: &StepOutcome) -> bool {
    outcome.status == StepStatus::Blocked
        && matches!(
            outcome.reason.as_deref(),
            Some(DIRTY_WORKTREE | EXTERNAL_WORKTREE)
        )
}

/// The destroy commands themselves failed: only then may the user go past
/// them. Another failure (their setting unreadable, a removal already under
/// way) is resumed, not skipped.
pub(super) fn destroy_commands_stopped(planned: &[PlannedStep]) -> bool {
    planned.iter().any(|step| {
        step.step == StepName::DestroyCommands
            && step.outcome.status == StepStatus::Blocked
            && step.outcome.reason.as_deref() == Some(DESTROY_SCRIPT_FAILED)
    })
}

pub(super) fn position(planned: &[PlannedStep], step: StepName) -> Option<usize> {
    planned.iter().position(|planned| planned.step == step)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(step: StepName, force: bool, outcome: StepOutcome) -> PlannedStep {
        PlannedStep {
            step,
            force,
            implied: false,
            outcome,
        }
    }

    fn dirty() -> StepOutcome {
        StepOutcome::blocked(DIRTY_WORKTREE.into(), "changes".into())
    }

    fn reason(waiting: Waiting) -> Option<&'static str> {
        match waiting {
            Waiting::On(reason) => Some(reason),
            Waiting::No | Waiting::KeepsItsBlock => None,
        }
    }

    #[test]
    fn the_worktree_waits_for_its_destroy_commands_and_the_branch_for_the_worktree() {
        let planned = [
            step(StepName::DestroyCommands, false, StepOutcome::pending(None)),
            step(StepName::Worktree, false, StepOutcome::pending(None)),
            step(StepName::Branch, false, StepOutcome::pending(None)),
        ];
        assert!(matches!(
            waiting_on(&planned, StepName::DestroyCommands),
            Waiting::No
        ));
        assert_eq!(
            reason(waiting_on(&planned, StepName::Worktree)),
            Some(WAITING_FOR_DESTROY_COMMANDS)
        );
        assert_eq!(
            reason(waiting_on(&planned, StepName::Branch)),
            Some(WAITING_FOR_WORKTREE)
        );

        let skipped = [
            step(
                StepName::DestroyCommands,
                false,
                StepOutcome::skipped("after they failed"),
            ),
            step(StepName::Worktree, false, StepOutcome::pending(None)),
        ];
        assert!(matches!(
            waiting_on(&skipped, StepName::Worktree),
            Waiting::No
        ));
    }

    fn waiting_for_confirmation() -> StepOutcome {
        StepOutcome::pending(Some(WAITING_FOR_CONFIRMATION.into()))
    }

    #[test]
    fn a_worktree_refused_for_its_changes_keeps_its_block_until_forced() {
        let refused = [
            step(StepName::DestroyCommands, false, waiting_for_confirmation()),
            step(StepName::Worktree, false, dirty()),
        ];
        assert!(matches!(
            waiting_on(&refused, StepName::Worktree),
            Waiting::KeepsItsBlock
        ));
        let forced = [
            step(StepName::DestroyCommands, false, waiting_for_confirmation()),
            step(StepName::Worktree, true, dirty()),
        ];
        assert_eq!(
            reason(waiting_on(&forced, StepName::Worktree)),
            Some(WAITING_FOR_DESTROY_COMMANDS)
        );
    }

    #[test]
    fn an_unconfirmed_removal_gives_way_once_the_commands_ran_on_a_clean_worktree() {
        // Committed since, resumed: the commands ran and failed, so the
        // worktree waits on them, not on a discard it no longer needs.
        let failed = StepOutcome::blocked(DESTROY_SCRIPT_FAILED.into(), "exit 1".into());
        let planned = [
            step(StepName::DestroyCommands, false, failed),
            step(StepName::Worktree, false, dirty()),
        ];
        assert_eq!(
            reason(waiting_on(&planned, StepName::Worktree)),
            Some(WAITING_FOR_DESTROY_COMMANDS)
        );
        assert!(destroy_commands_stopped(&planned));
    }

    #[test]
    fn only_the_commands_own_failure_can_be_gone_past() {
        let busy = [step(
            StepName::DestroyCommands,
            false,
            StepOutcome::failed("This worktree is already being removed."),
        )];
        assert!(!destroy_commands_stopped(&busy));
    }

    #[test]
    fn the_destroy_commands_run_under_the_worktree_removals_consent() {
        let planned = [
            step(StepName::DestroyCommands, false, StepOutcome::pending(None)),
            step(StepName::Worktree, true, StepOutcome::pending(None)),
            step(StepName::Branch, false, StepOutcome::pending(None)),
        ];
        assert!(consent_of(&planned, StepName::DestroyCommands).force);
        assert!(!consent_of(&planned, StepName::DestroyCommands).skip_destroy_commands);
        assert!(consent_of(&planned, StepName::Worktree).skip_destroy_commands);
        assert!(!consent_of(&planned, StepName::Branch).force);
        // Planned before the commands existed: the removal runs them itself.
        let without_step = [step(StepName::Worktree, false, StepOutcome::pending(None))];
        assert!(!consent_of(&without_step, StepName::Worktree).skip_destroy_commands);
        assert!(unconfirmed_removal(StepName::DestroyCommands, &dirty()).is_some());
        assert!(unconfirmed_removal(StepName::Worktree, &dirty()).is_none());
    }
}
