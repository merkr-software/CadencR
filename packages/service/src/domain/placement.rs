//! Where a task can run in the mesh, and why: a pure, deterministic engine.
//!
//! The caller gathers one [`PlacementCandidate`] per known machine (online
//! state, whether it holds the project, its load, protocol compatibility) and
//! the project's pin ([`preferred_machine`]); [`place`] then ranks every
//! machine, lists what excludes each ineligible one ([`ExclusionCode`]) and
//! why each one ranks where it does ([`ReasonCode`]). Nothing here reads the
//! clock, the network or the database, so the same request always gives the
//! same decision. The ranking rules are documented in `ranking.rs`.

mod eligibility;
mod model;
mod pin;
mod ranking;
mod summary;

pub use model::{
    ExclusionCode, PlacementCandidate, PlacementDecision, PlacementRequest, PlacementTask,
    ProjectAvailability, RankedCandidate, ReasonCode,
};
pub use pin::{is_preferred_machine_value, preferred_machine, PREFERRED_MACHINE_KEY};
pub use summary::{keep_summary, normalize_summary, PlacementSummary, PLACEMENT_SETTING_KEY};

/// Rank every candidate and choose the best eligible one, if any.
pub fn place(request: &PlacementRequest) -> PlacementDecision {
    let ranked = ranking::rank(request);
    let chosen = ranked
        .first()
        .filter(|best| best.eligible)
        .map(|best| best.node_id.clone());
    PlacementDecision { chosen, ranked }
}

#[cfg(test)]
mod test_support {
    use super::{PlacementCandidate, PlacementTask, ProjectAvailability};
    use crate::domain::mesh::models::{
        GitCapability, NodeCapabilities, NodeInfo, ProviderCapability,
    };

    pub const PROVIDER: &str = "acme";

    pub fn task() -> PlacementTask {
        PlacementTask::builder()
            .project("github.com/acme/app")
            .provider_id(PROVIDER)
            .build()
    }

    /// An online, compatible, idle machine that has the project and a
    /// signed-in provider.
    pub fn candidate(id: &str, name: &str) -> PlacementCandidate {
        PlacementCandidate::builder()
            .node(NodeInfo {
                id: id.into(),
                name: name.into(),
                os: "linux".into(),
                arch: "x86_64".into(),
                cadencr_version: "1.0.0".into(),
                headless: false,
                is_self: false,
                base_url: None,
                capabilities: Some(NodeCapabilities {
                    providers: vec![ProviderCapability {
                        id: PROVIDER.into(),
                        label: "Acme".into(),
                        installed: true,
                        version: Some("1.0".into()),
                        authenticated: Some(true),
                        detail: None,
                    }],
                    git: GitCapability {
                        available: true,
                        version: Some("2.50.0".into()),
                        detail: None,
                    },
                    can_execute: true,
                    probed_at: "2026-12-11T00:00:00Z".into(),
                }),
                last_seen_at: None,
                created_at: "2026-12-11T00:00:00Z".into(),
                updated_at: "2026-12-11T00:00:00Z".into(),
            })
            .online(true)
            .project(ProjectAvailability::Present)
            .protocol_compatible(true)
            .build()
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{candidate, task};
    use super::*;
    use ExclusionCode as X;
    use ReasonCode as R;

    fn request(candidates: Vec<PlacementCandidate>) -> PlacementRequest {
        PlacementRequest::builder()
            .task(task())
            .requesting_node_id("me")
            .candidates(candidates)
            .build()
    }

    fn order(decision: &PlacementDecision) -> Vec<&str> {
        decision.ranked.iter().map(|r| r.node_id.as_str()).collect()
    }

    fn entry<'a>(decision: &'a PlacementDecision, id: &str) -> &'a RankedCandidate {
        decision.ranked.iter().find(|r| r.node_id == id).unwrap()
    }

    fn loaded(id: &str, name: &str, running: u32, max: Option<u32>) -> PlacementCandidate {
        let mut machine = candidate(id, name);
        machine.running_agents = running;
        machine.max_parallel = max;
        machine
    }

    fn with_project(id: &str, project: ProjectAvailability) -> PlacementCandidate {
        let mut machine = candidate(id, id);
        machine.project = project;
        machine
    }

    /// Candidates, pin, expected order, reasons of the winner.
    type RuleCase = (
        Vec<PlacementCandidate>,
        Option<&'static str>,
        Vec<&'static str>,
        Vec<R>,
    );

    #[test]
    fn each_rule_beats_every_later_one() {
        let cases: Vec<RuleCase> = vec![
            // An eligible pin beats the requester, the project and the load.
            (
                vec![loaded("me", "a", 0, None), {
                    let mut pin = loaded("pin", "z", 2, Some(3));
                    pin.project = ProjectAvailability::Cloneable;
                    pin
                }],
                Some("pin"),
                vec!["pin", "me"],
                vec![R::Pinned, R::WillClone],
            ),
            // Having the project beats being the requester and the load.
            (
                vec![
                    {
                        let mut me = loaded("me", "a", 0, None);
                        me.project = ProjectAvailability::Cloneable;
                        me
                    },
                    loaded("has", "z", 2, Some(3)),
                ],
                None,
                vec!["has", "me"],
                vec![R::HasProject],
            ),
            // Being the requester beats the load and the name.
            (
                vec![loaded("other", "a", 0, None), loaded("me", "z", 2, Some(3))],
                None,
                vec!["me", "other"],
                vec![R::HasProject, R::RequestingMachine],
            ),
            // Lower load beats the power source.
            (
                vec![
                    {
                        let mut battery = loaded("idle", "a", 0, Some(4));
                        battery.on_battery = Some(true);
                        battery
                    },
                    loaded("busy", "z", 1, Some(4)),
                ],
                None,
                vec!["idle", "busy"],
                vec![R::HasProject, R::LessLoaded],
            ),
            // Lower load beats the name.
            (
                vec![
                    loaded("busy", "a", 2, Some(4)),
                    loaded("idle", "z", 1, Some(4)),
                ],
                None,
                vec!["idle", "busy"],
                vec![R::HasProject, R::LessLoaded],
            ),
            // AC power beats the name; an unknown source counts as AC.
            (
                vec![
                    {
                        let mut battery = candidate("battery", "a");
                        battery.on_battery = Some(true);
                        battery
                    },
                    candidate("unknown", "z"),
                ],
                None,
                vec!["unknown", "battery"],
                vec![R::HasProject, R::OnAcPower],
            ),
            // Everything else equal: the name decides.
            (
                vec![candidate("b", "Beta"), candidate("a", "alpha")],
                None,
                vec!["a", "b"],
                vec![R::HasProject, R::NameOrder],
            ),
        ];
        for (candidates, pin, expected, winner_reasons) in cases {
            let mut placement = request(candidates);
            placement.pinned_node_id = pin.map(str::to_string);
            let decision = place(&placement);
            assert_eq!(order(&decision), expected);
            assert_eq!(decision.chosen.as_deref(), Some(expected[0]));
            assert_eq!(
                decision.ranked[0].score_reasons, winner_reasons,
                "{expected:?}"
            );
        }
    }

    #[test]
    fn load_is_a_share_of_the_limit_and_no_limit_counts_as_u32_max_slots() {
        let decision = place(&request(vec![
            loaded("half", "a", 2, Some(4)),
            loaded("third", "b", 1, Some(3)),
            loaded("unlimited", "c", 5, None),
            loaded("unlimited-idle", "d", 0, None),
            loaded("fourth", "e", 1, Some(4)),
            loaded("same-share-more-agents", "f", 2, Some(8)),
        ]));
        assert_eq!(
            order(&decision),
            vec![
                "unlimited-idle",
                "unlimited",
                "fourth",
                "same-share-more-agents",
                "third",
                "half"
            ]
        );
        assert!(decision.ranked[..5]
            .iter()
            .all(|r| r.score_reasons.contains(&R::LessLoaded)));
        assert!(!decision.ranked[5].score_reasons.contains(&R::LessLoaded));
        // Many agents with no limit still beat one agent on eight slots.
        let decision = place(&request(vec![
            loaded("limited", "a", 1, Some(8)),
            loaded("unlimited", "b", 50, None),
        ]));
        assert_eq!(order(&decision), vec!["unlimited", "limited"]);
    }

    #[test]
    fn ties_are_stable_whatever_the_input_order() {
        let machines = vec![
            candidate("id-2", "same"),
            candidate("id-1", "Same"),
            candidate("id-3", "SAME"),
            candidate("id-0", "Other"),
        ];
        let forward = place(&request(machines.clone()));
        let backward = place(&request(machines.into_iter().rev().collect()));
        assert_eq!(forward, backward);
        assert_eq!(order(&forward), vec!["id-0", "id-1", "id-2", "id-3"]);
        // Names equal but for ASCII case fall back to the id, like the
        // machine list; it still reads as a name tie-break.
        assert_eq!(
            forward.ranked[1].score_reasons,
            vec![R::HasProject, R::NameOrder]
        );
        // The last eligible machine has nothing below it to beat.
        assert_eq!(forward.ranked[3].score_reasons, vec![R::HasProject]);
    }

    #[test]
    fn every_machine_excluded_chooses_none_and_says_why() {
        let mut offline = candidate("off", "a");
        offline.online = false;
        let mut signed_out = candidate("out", "b");
        signed_out.node.capabilities.as_mut().unwrap().providers[0].authenticated = Some(false);
        let full = loaded("full", "c", 3, Some(3));
        let decision = place(&request(vec![full, signed_out, offline]));
        assert_eq!(decision.chosen, None);
        assert!(decision.ranked.iter().all(|r| !r.eligible));
        assert_eq!(entry(&decision, "off").exclusions, vec![X::Offline]);
        assert_eq!(
            entry(&decision, "out").exclusions,
            vec![X::ProviderSignedOut]
        );
        assert_eq!(entry(&decision, "full").exclusions, vec![X::AtCapacity]);
        assert!(place(&request(vec![])).chosen.is_none());
    }

    #[test]
    fn an_empty_pin_is_no_pin() {
        let mut placement = request(vec![candidate("me", "m")]);
        placement.pinned_node_id = Some(String::new());
        let decision = place(&placement);
        assert_eq!(
            decision.ranked[0].score_reasons,
            vec![R::HasProject, R::RequestingMachine]
        );
    }

    #[test]
    fn eligible_machines_rank_before_excluded_ones() {
        let mut pinned_offline = candidate("pin", "a");
        pinned_offline.online = false;
        let mut placement = request(vec![pinned_offline, candidate("ok", "z")]);
        placement.pinned_node_id = Some("pin".into());
        let decision = place(&placement);
        assert_eq!(order(&decision), vec!["ok", "pin"]);
        let pin = entry(&decision, "pin");
        assert!(!pin.eligible);
        assert_eq!(pin.score_reasons, vec![R::Pinned, R::HasProject]);
    }

    #[test]
    fn an_excluded_or_unknown_pin_falls_back_with_pin_unavailable() {
        for pin in ["pin", "gone"] {
            let mut signed_out = candidate("pin", "a");
            signed_out.node.capabilities.as_mut().unwrap().providers[0].authenticated = Some(false);
            let mut placement = request(vec![
                signed_out,
                candidate("me", "m"),
                candidate("other", "o"),
            ]);
            placement.pinned_node_id = Some(pin.into());
            let decision = place(&placement);
            assert_eq!(decision.chosen.as_deref(), Some("me"));
            assert_eq!(
                entry(&decision, "me").score_reasons,
                vec![R::PinUnavailable, R::HasProject, R::RequestingMachine]
            );
            assert_eq!(
                entry(&decision, "other").score_reasons,
                vec![R::PinUnavailable, R::HasProject]
            );
        }
    }

    #[test]
    fn a_phone_requester_ranks_on_project_then_load() {
        let mut placement = request(vec![
            with_project("clone", ProjectAvailability::Cloneable),
            loaded("busy", "a", 1, Some(2)),
            loaded("idle", "b", 0, Some(2)),
        ]);
        placement.requesting_node_id = None;
        let decision = place(&placement);
        assert_eq!(order(&decision), vec!["idle", "busy", "clone"]);
        assert!(decision
            .ranked
            .iter()
            .all(|r| !r.score_reasons.contains(&R::RequestingMachine)));
        assert_eq!(entry(&decision, "clone").score_reasons, vec![R::WillClone]);
    }

    #[test]
    fn a_task_without_a_project_ignores_project_availability() {
        let mut placement = request(vec![
            with_project("missing", ProjectAvailability::Missing),
            with_project("clone", ProjectAvailability::Cloneable),
        ]);
        placement.task.project = None;
        let decision = place(&placement);
        assert_eq!(order(&decision), vec!["clone", "missing"]);
        assert!(decision.ranked.iter().all(|r| r.eligible));
        assert_eq!(decision.ranked[0].score_reasons, vec![R::NameOrder]);
    }

    /// A(80 %) beats B(unknown) by name, B beats C(10 %) by name, and C
    /// beats A by load: a cycle, unless the unknown load stops the load rule
    /// for the whole group. Every input order then gives one order.
    #[test]
    fn an_unknown_load_keeps_the_order_total_in_every_input_order() {
        let mut b = loaded("b", "b", 0, None);
        b.load_known = false;
        let machines = [
            loaded("a", "a", 8, Some(10)),
            b,
            loaded("c", "c", 1, Some(10)),
        ];
        let orders = [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ];
        for indices in orders {
            let mut placement = request(indices.iter().map(|&i| machines[i].clone()).collect());
            placement.requesting_node_id = None;
            let decision = place(&placement);
            assert_eq!(order(&decision), vec!["a", "b", "c"], "{indices:?}");
            assert_eq!(
                entry(&decision, "a").score_reasons,
                vec![R::HasProject, R::NameOrder]
            );
        }
        // Without the unknown machine, load decides between the other two.
        let mut placement = request(vec![machines[0].clone(), machines[2].clone()]);
        placement.requesting_node_id = None;
        assert_eq!(order(&place(&placement)), vec!["c", "a"]);
    }

    #[test]
    fn an_unknown_load_never_ranks_as_less_busy() {
        let mut silent = loaded("silent", "a", 0, None);
        silent.load_known = false;
        let mut placement = request(vec![silent, loaded("busy", "b", 3, Some(4))]);
        placement.requesting_node_id = None;
        let decision = place(&placement);
        // The load rule ties; the name decides, and says so.
        assert_eq!(order(&decision), vec!["silent", "busy"]);
        assert_eq!(
            entry(&decision, "silent").score_reasons,
            vec![R::HasProject, R::NameOrder]
        );
    }

    #[test]
    fn a_missing_project_is_excluded_and_unknown_sign_in_is_flagged() {
        let mut unknown = candidate("unknown", "u");
        unknown.node.capabilities.as_mut().unwrap().providers[0].authenticated = None;
        let decision = place(&request(vec![
            with_project("missing", ProjectAvailability::Missing),
            unknown,
        ]));
        assert_eq!(decision.chosen.as_deref(), Some("unknown"));
        assert_eq!(
            entry(&decision, "unknown").score_reasons,
            vec![R::HasProject, R::ProviderAuthUnknown]
        );
        assert_eq!(
            entry(&decision, "missing").exclusions,
            vec![X::ProjectUnavailable]
        );
    }

    #[test]
    fn a_machine_the_device_cannot_reach_is_excluded_even_when_pinned() {
        let mut hidden = candidate("hidden", "a");
        hidden.reachable_from_device = false;
        let mut placement = request(vec![hidden, candidate("ok", "z")]);
        placement.pinned_node_id = Some("hidden".into());
        let decision = place(&placement);
        assert_eq!(decision.chosen.as_deref(), Some("ok"));
        assert_eq!(
            entry(&decision, "hidden").exclusions,
            vec![X::UnreachableFromDevice]
        );
        assert_eq!(
            entry(&decision, "ok").score_reasons,
            vec![R::PinUnavailable, R::HasProject]
        );
    }

    #[test]
    fn codes_serialize_as_snake_case() {
        assert_eq!(
            serde_json::to_value([R::PinUnavailable, R::WillClone]).unwrap(),
            serde_json::json!(["pin_unavailable", "will_clone"])
        );
        assert_eq!(
            serde_json::to_value([X::ProviderSignedOut, X::UnreachableFromDevice]).unwrap(),
            serde_json::json!(["provider_signed_out", "unreachable_from_device"])
        );
    }
}
