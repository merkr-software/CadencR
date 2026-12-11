//! Whether one machine can take a task, and why not. Every exclusion is
//! reported, not only the first, so the UI can show all that stands in the
//! way.

use super::model::{ExclusionCode, PlacementCandidate, PlacementTask, ProjectAvailability};
use crate::domain::mesh::models::ProviderCapability;

/// Every reason `candidate` cannot take `task`, in [`ExclusionCode`] order.
pub(super) fn exclusions(
    task: &PlacementTask,
    candidate: &PlacementCandidate,
) -> Vec<ExclusionCode> {
    let mut found = Vec::new();
    if !candidate.online {
        found.push(ExclusionCode::Offline);
    }
    if !candidate.reachable_from_device {
        found.push(ExclusionCode::UnreachableFromDevice);
    }
    match &candidate.node.capabilities {
        None => found.push(ExclusionCode::CapabilitiesUnknown),
        Some(capabilities) => {
            let before = found.len();
            match task_provider(task, candidate) {
                Some(provider) if provider.installed => {
                    if provider.authenticated == Some(false) {
                        found.push(ExclusionCode::ProviderSignedOut);
                    }
                }
                _ => found.push(ExclusionCode::ProviderNotInstalled),
            }
            if !capabilities.git.available {
                found.push(ExclusionCode::GitMissing);
            }
            // The probe's summary only adds something when the precise
            // checks above found nothing (a peer whose summary disagrees
            // with its own details): otherwise it would repeat their cause.
            if !capabilities.can_execute && found.len() == before {
                found.insert(before, ExclusionCode::CannotExecute);
            }
        }
    }
    if !candidate.protocol_compatible {
        found.push(ExclusionCode::VersionIncompatible);
    }
    if is_at_capacity(candidate) {
        found.push(ExclusionCode::AtCapacity);
    }
    if task.project.is_some() && candidate.project == ProjectAvailability::Missing {
        found.push(ExclusionCode::ProjectUnavailable);
    }
    found
}

/// The task's provider is installed and usable, but its sign-in cannot be
/// known before a turn.
pub(super) fn provider_auth_unknown(task: &PlacementTask, candidate: &PlacementCandidate) -> bool {
    task_provider(task, candidate)
        .is_some_and(|provider| provider.installed && provider.authenticated.is_none())
}

/// What the machine's probe says about the task's provider.
fn task_provider<'a>(
    task: &PlacementTask,
    candidate: &'a PlacementCandidate,
) -> Option<&'a ProviderCapability> {
    candidate
        .node
        .capabilities
        .as_ref()?
        .providers
        .iter()
        .find(|provider| provider.id == task.provider_id)
}

fn is_at_capacity(candidate: &PlacementCandidate) -> bool {
    candidate
        .max_parallel
        .is_some_and(|max| candidate.running_agents >= max)
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{candidate, task};
    use super::*;
    use crate::domain::mesh::capabilities::can_execute;

    /// Recompute `can_execute` the way a real probe does after a test edited
    /// the probe's details.
    fn reprobe(candidate: &mut PlacementCandidate) {
        if let Some(capabilities) = candidate.node.capabilities.as_mut() {
            capabilities.can_execute = can_execute(&capabilities.providers, &capabilities.git);
        }
    }

    #[test]
    fn a_ready_machine_has_no_exclusion() {
        assert!(exclusions(&task(), &candidate("a", "A")).is_empty());
    }

    #[test]
    fn each_shortcoming_has_its_own_code() {
        type Breaker = fn(&mut PlacementCandidate);
        let cases: [(Breaker, ExclusionCode); 9] = [
            (|c| c.online = false, ExclusionCode::Offline),
            (
                |c| c.reachable_from_device = false,
                ExclusionCode::UnreachableFromDevice,
            ),
            (
                |c| c.node.capabilities = None,
                ExclusionCode::CapabilitiesUnknown,
            ),
            (
                |c| c.node.capabilities.as_mut().unwrap().providers[0].installed = false,
                ExclusionCode::ProviderNotInstalled,
            ),
            (
                |c| c.node.capabilities.as_mut().unwrap().providers.clear(),
                ExclusionCode::ProviderNotInstalled,
            ),
            (
                |c| c.node.capabilities.as_mut().unwrap().providers[0].authenticated = Some(false),
                ExclusionCode::ProviderSignedOut,
            ),
            (
                |c| c.node.capabilities.as_mut().unwrap().git.available = false,
                ExclusionCode::GitMissing,
            ),
            (
                |c| c.protocol_compatible = false,
                ExclusionCode::VersionIncompatible,
            ),
            (
                |c| c.project = ProjectAvailability::Missing,
                ExclusionCode::ProjectUnavailable,
            ),
        ];
        for (breaker, code) in cases {
            let mut broken = candidate("a", "A");
            breaker(&mut broken);
            reprobe(&mut broken);
            assert_eq!(exclusions(&task(), &broken), vec![code], "{code:?}");
        }
    }

    #[test]
    fn cannot_execute_only_speaks_when_nothing_more_precise_does() {
        // A probe whose summary disagrees with its details (an older peer).
        let mut odd = candidate("a", "A");
        odd.node.capabilities.as_mut().unwrap().can_execute = false;
        odd.online = false;
        assert_eq!(
            exclusions(&task(), &odd),
            vec![ExclusionCode::Offline, ExclusionCode::CannotExecute]
        );
        // A real probe of a machine whose only provider is signed out: the
        // summary is false too, but the precise code says why.
        let mut signed_out = candidate("a", "A");
        signed_out.node.capabilities.as_mut().unwrap().providers[0].authenticated = Some(false);
        reprobe(&mut signed_out);
        assert!(!signed_out.node.capabilities.as_ref().unwrap().can_execute);
        assert_eq!(
            exclusions(&task(), &signed_out),
            vec![ExclusionCode::ProviderSignedOut]
        );
    }

    #[test]
    fn only_the_task_provider_counts() {
        let mut other = candidate("a", "A");
        other.node.capabilities.as_mut().unwrap().providers[0].id = "other".into();
        assert_eq!(
            exclusions(&task(), &other),
            vec![ExclusionCode::ProviderNotInstalled]
        );
    }

    #[test]
    fn capacity_is_reached_at_the_limit_and_absent_without_one() {
        for (running, max, full) in [
            (2, Some(3), false),
            (3, Some(3), true),
            (4, Some(3), true),
            (0, Some(0), true),
            (50, None, false),
        ] {
            let mut busy = candidate("a", "A");
            busy.running_agents = running;
            busy.max_parallel = max;
            assert_eq!(
                exclusions(&task(), &busy).contains(&ExclusionCode::AtCapacity),
                full,
                "{running}/{max:?}"
            );
        }
    }

    #[test]
    fn a_missing_project_only_matters_for_a_project_task() {
        let mut missing = candidate("a", "A");
        missing.project = ProjectAvailability::Missing;
        let mut projectless = task();
        projectless.project = None;
        assert!(exclusions(&projectless, &missing).is_empty());
        let mut cloneable = candidate("a", "A");
        cloneable.project = ProjectAvailability::Cloneable;
        assert!(exclusions(&task(), &cloneable).is_empty());
    }

    #[test]
    fn every_exclusion_is_listed_in_code_order() {
        let mut broken = candidate("a", "A");
        broken.online = false;
        broken.protocol_compatible = false;
        broken.project = ProjectAvailability::Missing;
        broken.node.capabilities.as_mut().unwrap().git.available = false;
        reprobe(&mut broken);
        assert_eq!(
            exclusions(&task(), &broken),
            vec![
                ExclusionCode::Offline,
                ExclusionCode::GitMissing,
                ExclusionCode::VersionIncompatible,
                ExclusionCode::ProjectUnavailable,
            ]
        );
    }

    #[test]
    fn unknown_sign_in_is_allowed_but_flagged() {
        let mut unknown = candidate("a", "A");
        unknown.node.capabilities.as_mut().unwrap().providers[0].authenticated = None;
        assert!(exclusions(&task(), &unknown).is_empty());
        assert!(provider_auth_unknown(&task(), &unknown));
        assert!(!provider_auth_unknown(&task(), &candidate("a", "A")));
        let mut absent = candidate("a", "A");
        absent.node.capabilities = None;
        assert!(!provider_auth_unknown(&task(), &absent));
    }
}
