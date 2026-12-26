//! `POST /api/mesh/placement`: gather what the placement engine reads about
//! every machine of the mesh, ask it, and answer with names.
//!
//! Each online peer is asked whether it holds the project
//! (`GET /api/projects/by-origin`, in parallel, bounded); a peer that cannot
//! answer is excluded with `project_unavailable` and the error as `detail`,
//! never dropped from the list.

use std::collections::HashMap;
use std::future::Future;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::models::NodeInfo;
use super::view::{self, MeshNode};
use crate::domain::features::placement::ReasonCode;
use crate::domain::mesh::placement::{
    self, ExclusionCode, PlacementCandidate, PlacementRequest, PlacementTask, ProjectAvailability,
};
use crate::domain::mesh::state::MeshState;
use crate::domain::projects::{origin, remote_identity, repository as projects_repo};
use crate::error::AppError;

/// Body of `POST /api/mesh/placement`: exactly one of `project_id` and
/// `origin_identity`.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct PlacementQuery {
    /// A project of the machine answering.
    pub project_id: Option<i64>,
    /// A normalized remote identity (`host/owner/repo`), for a client that
    /// only knows the project by its origin.
    pub origin_identity: Option<String>,
    pub provider_id: String,
    pub model_id: Option<String>,
    /// Machines the client cannot reach itself: excluded with
    /// `unreachable_from_device`.
    #[serde(default)]
    pub exclude_unreachable: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacedMachine {
    pub node_id: String,
    pub name: String,
}

/// One machine of the answer: best first, excluded ones last.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacementEntry {
    pub node_id: String,
    pub name: String,
    pub is_self: bool,
    pub eligible: bool,
    /// Why it ranks where it does, in rule order.
    pub reasons: Vec<ReasonCode>,
    /// Why it cannot take the task; empty when eligible.
    pub exclusions: Vec<ExclusionCode>,
    /// The error behind an exclusion when asking the machine failed.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacementAnswer {
    /// The machine to run on; `null` when every machine is excluded.
    pub chosen: Option<PlacedMachine>,
    pub ranked: Vec<PlacementEntry>,
    /// The project's preferred machine, when set.
    pub pinned_node_id: Option<String>,
}

/// What a peer said about the project.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PeerProject {
    Present,
    Absent,
    /// It could not be asked or did not answer: why.
    Failed(String),
}

/// The project the query names, as this machine knows it.
struct Target {
    /// This machine holds it under this id.
    local_id: Option<i64>,
    /// Its mesh-wide identity; `None` for a project without a remote.
    identity: Option<String>,
}

/// Which machine asks, for the "requesting machine" rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Requester {
    /// This machine's own desktop: it ranks first among equals.
    ThisMachine,
    /// A paired device, or this machine on nobody's behalf (a schedule): no
    /// machine is preferred for asking.
    Nobody,
}

/// Decide where the task runs for `requester`. `lookup` asks one online
/// peer whether it holds the project.
pub async fn decide<F, Fut>(
    state: &MeshState,
    query: &PlacementQuery,
    requester: Requester,
    lookup: F,
) -> Result<PlacementAnswer, AppError>
where
    F: Fn(MeshNode, String) -> Fut,
    Fut: Future<Output = PeerProject>,
{
    if query.provider_id.trim().is_empty() {
        return Err(AppError::BadRequest("provider_id is required".into()));
    }
    let target = resolve_target(state, query).await?;
    // A project this machine lacks: the pin the mesh holds for its repository.
    let pinned = match (target.local_id, target.identity.as_deref()) {
        (Some(id), _) => placement::preferred_machine(&state.read_pool, id).await?,
        (None, Some(identity)) => super::project_pins::pinned_for_origin(state, identity).await?,
        (None, None) => None,
    };
    let nodes = view::nodes(state).await?;
    let asks = nodes.iter().filter_map(|node| {
        let identity = target.identity.clone()?;
        (!node.is_self && node.online).then(|| {
            let id = node.id.clone();
            let answer = lookup(node.clone(), identity);
            async move { (id, answer.await) }
        })
    });
    let answers: HashMap<String, PeerProject> =
        futures::future::join_all(asks).await.into_iter().collect();
    let candidates = nodes
        .iter()
        .map(|node| candidate(node, &target, &answers, &query.exclude_unreachable))
        .collect();
    let self_id = nodes
        .iter()
        .find(|node| node.is_self)
        .map(|node| node.id.clone());
    let task = PlacementTask::builder()
        .maybe_project(
            target
                .identity
                .clone()
                .or_else(|| target.local_id.map(|id| format!("local:{id}"))),
        )
        .provider_id(query.provider_id.clone())
        .maybe_model_id(query.model_id.clone())
        .build();
    let request = PlacementRequest::builder()
        .task(task)
        .maybe_requesting_node_id(match requester {
            Requester::ThisMachine => self_id,
            Requester::Nobody => None,
        })
        .maybe_pinned_node_id(pinned.clone())
        .candidates(candidates)
        .build();
    Ok(answer(
        &placement::place(&request),
        &nodes,
        &answers,
        pinned,
    ))
}

async fn resolve_target(state: &MeshState, query: &PlacementQuery) -> Result<Target, AppError> {
    match (query.project_id, query.origin_identity.as_deref()) {
        (Some(id), None) => {
            let project = projects_repo::get_project(&state.read_pool, id).await?;
            Ok(Target {
                local_id: Some(project.id),
                identity: project.origin_identity,
            })
        }
        (None, Some(text)) => {
            let identity = remote_identity::parse_identity(text).map_err(|error| {
                AppError::BadRequest(format!("invalid origin_identity: {error}"))
            })?;
            let local_id = match origin::find_by_origin(
                &state.write_pool,
                &state.projects.project_origins,
                &identity,
            )
            .await
            {
                Ok(project) => Some(project.id),
                Err(error) if error.code() == "PROJECT_ORIGIN_NOT_FOUND" => None,
                Err(error) => return Err(error),
            };
            Ok(Target {
                local_id,
                identity: Some(identity.to_string()),
            })
        }
        _ => Err(AppError::BadRequest(
            "give exactly one of project_id and origin_identity".into(),
        )),
    }
}

fn candidate(
    node: &MeshNode,
    target: &Target,
    answers: &HashMap<String, PeerProject>,
    unreachable: &[String],
) -> PlacementCandidate {
    let project = if node.is_self {
        match target.local_id {
            Some(_) => ProjectAvailability::Present,
            None => ProjectAvailability::Cloneable,
        }
    } else if target.identity.is_none() {
        ProjectAvailability::Missing
    } else {
        match answers.get(&node.id) {
            Some(PeerProject::Present) => ProjectAvailability::Present,
            Some(PeerProject::Failed(_)) => ProjectAvailability::Missing,
            // Not asked (offline: excluded anyway) or not there.
            Some(PeerProject::Absent) | None => ProjectAvailability::Cloneable,
        }
    };
    let load = node.load.as_ref();
    PlacementCandidate::builder()
        .node(node_info(node))
        .online(node.online)
        .project(project)
        .running_agents(load.map_or(0, |load| load.running_agents))
        .maybe_max_parallel(load.and_then(|load| load.max_parallel))
        .load_known(load.is_some())
        // The mesh has no wire protocol version yet: every paired CadencR
        // speaks this one.
        .protocol_compatible(true)
        .maybe_on_battery(load.and_then(|load| load.on_battery))
        .reachable_from_device(!unreachable.contains(&node.id))
        .build()
}

/// The engine reads a machine's id, name and capabilities.
fn node_info(node: &MeshNode) -> NodeInfo {
    NodeInfo {
        id: node.id.clone(),
        name: node.name.clone(),
        os: node.os.clone(),
        arch: node.arch.clone(),
        cadencr_version: node.cadencr_version.clone(),
        headless: node.headless,
        is_self: node.is_self,
        base_url: None,
        capabilities: node.capabilities.clone(),
        last_seen_at: node.last_seen_at.clone(),
        created_at: String::new(),
        updated_at: String::new(),
    }
}

fn answer(
    decision: &placement::PlacementDecision,
    nodes: &[MeshNode],
    answers: &HashMap<String, PeerProject>,
    pinned_node_id: Option<String>,
) -> PlacementAnswer {
    let node = |id: &str| nodes.iter().find(|node| node.id == id);
    let name = |id: &str| node(id).map_or_else(|| id.to_string(), |node| node.name.clone());
    PlacementAnswer {
        chosen: decision.chosen.as_ref().map(|id| PlacedMachine {
            node_id: id.clone(),
            name: name(id),
        }),
        ranked: decision
            .ranked
            .iter()
            .map(|ranked| PlacementEntry {
                node_id: ranked.node_id.clone(),
                name: name(&ranked.node_id),
                is_self: node(&ranked.node_id).is_some_and(|node| node.is_self),
                eligible: ranked.eligible,
                reasons: checked_reasons(ranked, node(&ranked.node_id), answers),
                exclusions: ranked.exclusions.clone(),
                detail: match answers.get(&ranked.node_id) {
                    Some(PeerProject::Failed(error)) => Some(error.clone()),
                    _ => None,
                },
            })
            .collect(),
        pinned_node_id,
    }
}

/// The engine's reasons, less a project fact nobody checked: an offline peer
/// is not asked whether it holds the project (it is excluded anyway).
fn checked_reasons(
    ranked: &placement::RankedCandidate,
    node: Option<&MeshNode>,
    answers: &HashMap<String, PeerProject>,
) -> Vec<ReasonCode> {
    let unasked = node.is_some_and(|node| !node.is_self && !node.online)
        && !answers.contains_key(&ranked.node_id);
    ranked
        .score_reasons
        .iter()
        .copied()
        .filter(|reason| {
            !(unasked && matches!(reason, ReasonCode::HasProject | ReasonCode::WillClone))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::domain::mesh::models::{GitCapability, NodeCapabilities, ProviderCapability};
    use crate::domain::mesh::state::MeshContext;
    use crate::domain::mesh::wire::NodeAdvert;
    use crate::domain::mesh::{peers, repository};
    use ExclusionCode as X;
    use ReasonCode as R;

    const B: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    const C: &str = "1b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    const ORIGIN: &str = "github.com/acme/app";

    fn capabilities() -> NodeCapabilities {
        NodeCapabilities {
            providers: vec![ProviderCapability {
                id: "acme".into(),
                label: "Acme".into(),
                installed: true,
                version: None,
                authenticated: Some(true),
                detail: None,
            }],
            git: GitCapability {
                available: true,
                version: None,
                detail: None,
            },
            can_execute: true,
            probed_at: "2026-12-11T00:00:00Z".into(),
        }
    }

    async fn mesh() -> MeshContext {
        let state = MeshContext::quiet(crate::shared::test_query_plan::migrated_pool().await);
        let me = state.node.self_id(&state.pools()).await.unwrap();
        repository::set_capabilities(&state.write_pool, &me, &capabilities())
            .await
            .unwrap();
        for (id, name, online) in [(B, "devbox", true), (C, "laptop", false)] {
            let advert = NodeAdvert {
                id: id.into(),
                name: name.into(),
                os: "linux".into(),
                arch: "x86_64".into(),
                cadencr_version: "1.0.0".into(),
                headless: true,
                capabilities: Some(capabilities()),
                urls: vec![format!("https://{name}.example:5006")],
                fingerprint: Some("AB".into()),
                version: "v1".into(),
                key: None,
            };
            peers::merge_advert(&state.write_pool, &advert, true)
                .await
                .unwrap();
            if online {
                peers::touch_seen(&state.write_pool, id).await.unwrap();
            }
        }
        state
    }

    async fn local_project(state: &MeshState, origin: Option<&str>) -> i64 {
        let dir = tempfile::tempdir().unwrap().keep();
        let project = crate::domain::projects::service::create_project(
            &state.write_pool,
            "placement-endpoint",
            dir.to_str().unwrap(),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE projects SET origin_url = ?, origin_identity = ? WHERE id = ?")
            .bind(origin.map(|identity| format!("https://{identity}.git")))
            .bind(origin)
            .bind(project.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        project.id
    }

    fn query(project_id: Option<i64>, origin: Option<&str>) -> PlacementQuery {
        PlacementQuery {
            project_id,
            origin_identity: origin.map(str::to_string),
            provider_id: "acme".into(),
            model_id: None,
            exclude_unreachable: Vec::new(),
        }
    }

    /// A lookup answering `answer` for every peer, recording who was asked.
    type Asked = Arc<Mutex<Vec<String>>>;

    fn lookup(
        answer: PeerProject,
    ) -> (
        Asked,
        impl Fn(MeshNode, String) -> std::future::Ready<PeerProject>,
    ) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&asked);
        let lookup = move |node: MeshNode, identity: String| {
            assert_eq!(identity, ORIGIN);
            record.lock().unwrap().push(node.id);
            std::future::ready(answer.clone())
        };
        (asked, lookup)
    }

    fn entry<'a>(answer: &'a PlacementAnswer, id: &str) -> &'a PlacementEntry {
        answer
            .ranked
            .iter()
            .find(|entry| entry.node_id == id)
            .unwrap()
    }

    #[tokio::test]
    async fn the_peer_holding_the_project_beats_a_clone_here() {
        let state = mesh().await;
        let (asked, lookup) = lookup(PeerProject::Present);
        let answer = decide(
            &state,
            &query(None, Some(ORIGIN)),
            Requester::Nobody,
            lookup,
        )
        .await
        .unwrap();
        assert_eq!(
            asked.lock().unwrap().as_slice(),
            [B],
            "offline C is not asked"
        );
        let chosen = answer.chosen.clone().unwrap();
        assert_eq!(
            (chosen.node_id.as_str(), chosen.name.as_str()),
            (B, "devbox")
        );
        assert_eq!(entry(&answer, B).reasons, vec![R::HasProject]);
        let me = answer.ranked.iter().find(|entry| entry.is_self).unwrap();
        assert!(me.eligible);
        assert_eq!(me.reasons, vec![R::WillClone]);
        assert_eq!(entry(&answer, C).exclusions, vec![X::Offline]);
        // Nobody asked the offline peer about the project: no project fact.
        assert!(entry(&answer, C).reasons.is_empty());
    }

    #[tokio::test]
    async fn a_pin_wins_and_a_machine_the_device_cannot_reach_is_excluded() {
        let state = mesh().await;
        let project = local_project(&state, Some(ORIGIN)).await;
        crate::domain::settings_store::project_set(
            &state.write_pool,
            project,
            placement::PREFERRED_MACHINE_KEY,
            B,
        )
        .await
        .unwrap();
        let (_, present) = lookup(PeerProject::Present);
        let answer = decide(
            &state,
            &query(Some(project), None),
            Requester::ThisMachine,
            present,
        )
        .await
        .unwrap();
        assert_eq!(answer.pinned_node_id.as_deref(), Some(B));
        assert_eq!(answer.chosen.as_ref().unwrap().node_id, B);
        assert_eq!(entry(&answer, B).reasons, vec![R::Pinned, R::HasProject]);

        let mut hidden = query(Some(project), None);
        hidden.exclude_unreachable = vec![B.into()];
        let (_, present) = lookup(PeerProject::Present);
        let answer = decide(&state, &hidden, Requester::ThisMachine, present)
            .await
            .unwrap();
        let me = answer.ranked.iter().find(|entry| entry.is_self).unwrap();
        assert_eq!(answer.chosen.as_ref().unwrap().node_id, me.node_id);
        assert_eq!(
            me.reasons,
            vec![R::PinUnavailable, R::HasProject, R::RequestingMachine]
        );
        assert_eq!(entry(&answer, B).exclusions, vec![X::UnreachableFromDevice]);
    }

    /// Asked about a repository this machine lacks (a device of this
    /// machine, a project only on another one), Auto still honours the pin
    /// the mesh holds for it.
    #[tokio::test]
    async fn the_mesh_pin_of_a_repository_this_machine_lacks_is_honoured() {
        let state = mesh().await;
        let pin = crate::domain::mesh::wire::ProjectPinRecord {
            origin: ORIGIN.into(),
            node_id: B.into(),
            changed_at: "2026-12-12T09:00:00.000Z".into(),
            changed_by: B.into(),
        };
        crate::domain::mesh::project_pins::merge(&state, &[pin])
            .await
            .unwrap();
        let (_, present) = lookup(PeerProject::Present);
        let answer = decide(
            &state,
            &query(None, Some(ORIGIN)),
            Requester::ThisMachine,
            present,
        )
        .await
        .unwrap();
        assert_eq!(answer.pinned_node_id.as_deref(), Some(B));
        assert_eq!(answer.chosen.as_ref().unwrap().node_id, B);
        assert_eq!(entry(&answer, B).reasons, vec![R::Pinned, R::HasProject]);
    }

    #[tokio::test]
    async fn a_peer_that_cannot_answer_is_excluded_with_its_error() {
        let state = mesh().await;
        let project = local_project(&state, Some(ORIGIN)).await;
        let (_, failing) = lookup(PeerProject::Failed("devbox: connection refused".into()));
        let answer = decide(
            &state,
            &query(Some(project), None),
            Requester::Nobody,
            failing,
        )
        .await
        .unwrap();
        let b = entry(&answer, B);
        assert!(!b.eligible);
        assert_eq!(b.exclusions, vec![X::ProjectUnavailable]);
        assert_eq!(b.detail.as_deref(), Some("devbox: connection refused"));
        assert!(answer.chosen.unwrap().node_id != B);
    }

    #[tokio::test]
    async fn a_project_without_a_remote_stays_here_and_asks_nobody() {
        let state = mesh().await;
        let project = local_project(&state, None).await;
        let (asked, lookup) = lookup(PeerProject::Present);
        let answer = decide(
            &state,
            &query(Some(project), None),
            Requester::ThisMachine,
            lookup,
        )
        .await
        .unwrap();
        assert!(asked.lock().unwrap().is_empty());
        assert!(answer.ranked[0].is_self);
        assert_eq!(entry(&answer, B).exclusions, vec![X::ProjectUnavailable]);
    }

    #[tokio::test]
    async fn the_query_names_exactly_one_project_and_a_provider() {
        let state = mesh().await;
        for bad in [query(None, None), query(Some(1), Some(ORIGIN)), {
            let mut no_provider = query(None, Some(ORIGIN));
            no_provider.provider_id = " ".into();
            no_provider
        }] {
            let (_, lookup) = lookup(PeerProject::Absent);
            let error = decide(&state, &bad, Requester::ThisMachine, lookup)
                .await
                .unwrap_err();
            assert_eq!(error.code(), "BAD_REQUEST");
        }
    }
}
