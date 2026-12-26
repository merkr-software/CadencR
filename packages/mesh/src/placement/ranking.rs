//! Order the candidates and say why each one sits where it does.
//!
//! Rules, applied in order until one separates two machines:
//! 1. eligible machines before excluded ones;
//! 2. the project's pinned machine;
//! 3. for a project task: machines that have the project, then those that
//!    will clone it;
//! 4. the machine the user is on;
//! 5. lower load: `running / max_parallel`, compared exactly; a machine with
//!    no limit counts as having `u32::MAX` slots (so nearly unloaded next to
//!    any limit), and equal ratios go to fewer running agents. A machine
//!    whose load is unknown makes this rule tie for every machine that rules
//!    1 to 4 tie with it (its group), never ranking as less busy: one rule
//!    per group keeps the order a total order;
//! 6. AC power before battery (an unknown power source counts as AC);
//! 7. name, ignoring ASCII case, then node id: the order of the machine list
//!    (`name COLLATE NOCASE, id`).
//!
//! Node ids are unique, so the last rule separates any two machines and the
//! order never depends on the order candidates were given in.

use std::cmp::Ordering;

use super::eligibility::{exclusions, provider_auth_unknown};
use super::model::{
    ExclusionCode, PlacementCandidate, PlacementRequest, ProjectAvailability, RankedCandidate,
};
use cadencr_projects::features::placement::ReasonCode;

/// One candidate with what the rules read about it.
struct Assessed<'a> {
    candidate: &'a PlacementCandidate,
    exclusions: Vec<ExclusionCode>,
    pinned: bool,
    /// `None` for a task without a project.
    project: Option<ProjectAvailability>,
    requesting: bool,
    auth_unknown: bool,
    /// Every machine of its group (rules 1 to 4) reports its load.
    load_comparable: bool,
}

impl Assessed<'_> {
    fn eligible(&self) -> bool {
        self.exclusions.is_empty()
    }
}

/// The rule that separated two machines.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Rule {
    Eligibility,
    Pin,
    Project,
    Requesting,
    Load,
    Power,
    Name,
}

/// Every candidate, best first, with its reasons and exclusions.
pub(super) fn rank(request: &PlacementRequest) -> Vec<RankedCandidate> {
    let mut assessed: Vec<Assessed<'_>> = request
        .candidates
        .iter()
        .map(|candidate| assess(request, candidate))
        .collect();
    let unknown_groups: Vec<GroupKey> = assessed
        .iter()
        .filter(|entry| !entry.candidate.load_known)
        .map(group_key)
        .collect();
    for entry in &mut assessed {
        entry.load_comparable = !unknown_groups.contains(&group_key(entry));
    }
    assessed.sort_by(|a, b| compare(a, b).0);
    let pin_unavailable = pinned_node_id(request).is_some()
        && !assessed
            .iter()
            .any(|entry| entry.pinned && entry.eligible());
    (0..assessed.len())
        .map(|index| {
            let entry = &assessed[index];
            let next = assessed.get(index + 1).filter(|next| next.eligible());
            RankedCandidate {
                node_id: entry.candidate.node.id.clone(),
                eligible: entry.eligible(),
                score_reasons: reasons(entry, next, pin_unavailable),
                exclusions: entry.exclusions.clone(),
            }
        })
        .collect()
}

fn assess<'a>(request: &PlacementRequest, candidate: &'a PlacementCandidate) -> Assessed<'a> {
    let id = candidate.node.id.as_str();
    Assessed {
        candidate,
        exclusions: exclusions(&request.task, candidate),
        pinned: pinned_node_id(request) == Some(id),
        project: request.task.project.as_ref().map(|_| candidate.project),
        requesting: request.requesting_node_id.as_deref() == Some(id),
        auth_unknown: provider_auth_unknown(&request.task, candidate),
        load_comparable: true,
    }
}

/// What rules 1 to 4 read: machines with the same key reach the load rule
/// against each other.
type GroupKey = (bool, bool, u8, bool);

fn group_key(entry: &Assessed<'_>) -> GroupKey {
    (
        entry.eligible(),
        entry.pinned,
        project_rank(entry.project),
        entry.requesting,
    )
}

/// The pin, an empty one (the raw "no preference" setting) counting as none.
fn pinned_node_id(request: &PlacementRequest) -> Option<&str> {
    request
        .pinned_node_id
        .as_deref()
        .filter(|id| !id.is_empty())
}

/// Which of two machines ranks first (`Less` = `a`), and the rule that said so.
fn compare(a: &Assessed<'_>, b: &Assessed<'_>) -> (Ordering, Rule) {
    let rules = [
        (Rule::Eligibility, b.eligible().cmp(&a.eligible())),
        (Rule::Pin, b.pinned.cmp(&a.pinned)),
        (
            Rule::Project,
            project_rank(a.project).cmp(&project_rank(b.project)),
        ),
        (Rule::Requesting, b.requesting.cmp(&a.requesting)),
        (Rule::Load, compare_load(a, b)),
        (
            Rule::Power,
            on_battery(a.candidate).cmp(&on_battery(b.candidate)),
        ),
        (Rule::Name, compare_name(a.candidate, b.candidate)),
    ];
    rules
        .into_iter()
        .map(|(rule, ordering)| (ordering, rule))
        .find(|(ordering, _)| ordering.is_ne())
        .unwrap_or((Ordering::Equal, Rule::Name))
}

fn project_rank(project: Option<ProjectAvailability>) -> u8 {
    match project {
        None | Some(ProjectAvailability::Present) => 0,
        Some(ProjectAvailability::Cloneable) => 1,
        Some(ProjectAvailability::Missing) => 2,
    }
}

/// `running / max` compared by cross-multiplication, so no float rounding
/// decides a rank. No limit reads as `u32::MAX` slots. Reached only within
/// one group, which compares loads only when all of them are known.
fn compare_load(a: &Assessed<'_>, b: &Assessed<'_>) -> Ordering {
    if !(a.load_comparable && b.load_comparable) {
        return Ordering::Equal;
    }
    let (a, b) = (a.candidate, b.candidate);
    let capacity = |candidate: &PlacementCandidate| {
        u64::from(candidate.max_parallel.unwrap_or(u32::MAX).max(1))
    };
    let a_share = u64::from(a.running_agents) * capacity(b);
    let b_share = u64::from(b.running_agents) * capacity(a);
    a_share
        .cmp(&b_share)
        .then(a.running_agents.cmp(&b.running_agents))
}

fn on_battery(candidate: &PlacementCandidate) -> bool {
    candidate.on_battery == Some(true)
}

/// SQLite's `NOCASE`: ASCII letters folded, everything else compared as is.
fn compare_name(a: &PlacementCandidate, b: &PlacementCandidate) -> Ordering {
    folded(&a.node.name)
        .cmp(folded(&b.node.name))
        .then_with(|| a.node.id.cmp(&b.node.id))
}

fn folded(name: &str) -> impl Iterator<Item = u8> + '_ {
    name.bytes().map(|byte| byte.to_ascii_lowercase())
}

/// The facts that place `entry`, then the rule that put it ahead of the next
/// eligible machine when that rule is a tie-break (load, power or name).
fn reasons(
    entry: &Assessed<'_>,
    next: Option<&Assessed<'_>>,
    pin_unavailable: bool,
) -> Vec<ReasonCode> {
    let mut reasons = Vec::new();
    if entry.pinned {
        reasons.push(ReasonCode::Pinned);
    }
    if pin_unavailable && entry.eligible() {
        reasons.push(ReasonCode::PinUnavailable);
    }
    match entry.project {
        Some(ProjectAvailability::Present) => reasons.push(ReasonCode::HasProject),
        Some(ProjectAvailability::Cloneable) => reasons.push(ReasonCode::WillClone),
        Some(ProjectAvailability::Missing) | None => {}
    }
    if entry.requesting {
        reasons.push(ReasonCode::RequestingMachine);
    }
    if entry.auth_unknown {
        reasons.push(ReasonCode::ProviderAuthUnknown);
    }
    if entry.eligible() {
        match next.map(|next| compare(entry, next).1) {
            Some(Rule::Load) => reasons.push(ReasonCode::LessLoaded),
            Some(Rule::Power) => reasons.push(ReasonCode::OnAcPower),
            Some(Rule::Name) => reasons.push(ReasonCode::NameOrder),
            Some(Rule::Eligibility | Rule::Pin | Rule::Project | Rule::Requesting) | None => {}
        }
    }
    reasons
}
