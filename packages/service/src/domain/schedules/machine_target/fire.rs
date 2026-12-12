//! One run of a schedule that targets another machine (or Auto).

use chrono::Utc;
use uuid::Uuid;

use super::{pause_with_reason, unpaired_reason, RemoteRun, AUTO_TARGET};
use crate::app_state::AppState;
use crate::domain::mesh::launch_queue::deliver::{self, Delivery, LivePeer, PeerSide};
use crate::domain::mesh::launch_queue::model::{NewLaunch, Requester};
use crate::domain::mesh::launch_queue::{enqueue_for_schedule, project_origin};
use crate::domain::mesh::placement_query::{PlacementAnswer, PlacementQuery};
use crate::domain::mesh::placement_routes::place;
use crate::domain::mesh::session_wire::PeerBranch;
use crate::domain::mesh::{peers, view, MeshPools};
use crate::domain::placement::{keep_summary, PlacementSummary};
use crate::domain::projects::service::resolve_project_root;
use crate::domain::schedules::dispatch;
use crate::domain::schedules::fire::FireOutcome;
use crate::domain::schedules::models::{Schedule, ScheduleTarget};
use crate::domain::schedules::runtime::resolve_provider;
use crate::error::AppError;

/// Where Auto sends a run.
pub(super) enum Placed {
    Here(PlacementSummary),
    There(String, PlacementSummary),
}

/// Where Auto asks.
pub(super) trait Placer {
    async fn place(
        &self,
        state: &AppState,
        query: &PlacementQuery,
    ) -> Result<PlacementAnswer, AppError>;
}

/// The placement endpoint's own answer.
pub(super) struct LivePlacer;

impl Placer for LivePlacer {
    async fn place(
        &self,
        state: &AppState,
        query: &PlacementQuery,
    ) -> Result<PlacementAnswer, AppError> {
        place(state, query).await
    }
}

/// The mesh a run reaches: the machine it is handed to, and placement.
pub(super) struct Mesh<'a, P: PeerSide, L: Placer> {
    pub(super) peer: &'a P,
    pub(super) placer: &'a L,
}

/// Fire `schedule`, whose target is `node` (a machine id or `auto`).
pub async fn fire_elsewhere(
    state: &AppState,
    schedule: &Schedule,
    node: &str,
    occurrence: &str,
) -> FireOutcome {
    let mesh = Mesh {
        peer: &LivePeer(state),
        placer: &LivePlacer,
    };
    fire_through(state, schedule, node, occurrence, &mesh)
        .await
        .unwrap_or_else(|error| FireOutcome::Failed {
            error: error.to_string(),
        })
}

pub(super) async fn fire_through(
    state: &AppState,
    schedule: &Schedule,
    node: &str,
    occurrence: &str,
    mesh: &Mesh<'_, impl PeerSide, impl Placer>,
) -> Result<FireOutcome, AppError> {
    let project_id = schedule
        .target
        .project_id
        .ok_or_else(|| AppError::internal(format!("schedule {} has no project", schedule.id)))?;
    let (node_id, provider, placement) = if node == AUTO_TARGET {
        let provider = effective_provider(state, project_id, &schedule.target).await?;
        match place_auto(state, mesh.placer, project_id, &provider, &schedule.target).await? {
            Ok(Placed::Here(summary)) => {
                return run_here(state, schedule, occurrence, &summary).await
            }
            Ok(Placed::There(node_id, summary)) => (node_id, Some(provider), Some(summary)),
            Err(error) => return Ok(FireOutcome::Failed { error }),
        }
    } else {
        (node.to_string(), schedule.target.provider.clone(), None)
    };
    if peers::get(&state.read_pool, &node_id).await?.is_none() {
        pause_with_reason(&state.write_pool, schedule.id, &unpaired_reason(&node_id)).await?;
        return Ok(FireOutcome::Paused);
    }
    let launch = launch_of(state, schedule, project_id, &node_id, occurrence).await?;
    let launch = NewLaunch {
        provider,
        placement,
        ..launch
    };
    enqueue_for_schedule(state, &launch).await?;
    let mut remote = RemoteRun {
        node_id: node_id.clone(),
        queue_uuid: launch.uuid.clone(),
        conversation_uuid: None,
    };
    if !is_online(state, &node_id).await? {
        state.mesh.net().wake_queue();
        return Ok(FireOutcome::Elsewhere(remote));
    }
    match deliver::deliver_through(state, &launch.uuid, mesh.peer).await? {
        Delivery::Delivered {
            conversation_uuid, ..
        } => {
            remote.conversation_uuid = conversation_uuid;
            Ok(FireOutcome::Elsewhere(remote))
        }
        Delivery::Failed(error) => Ok(FireOutcome::Failed {
            error: error.message,
        }),
        Delivery::Retrying(_) | Delivery::NotClaimed | Delivery::Cancelled => {
            Ok(FireOutcome::Elsewhere(remote))
        }
    }
}

pub(super) async fn effective_provider(
    state: &AppState,
    project_id: i64,
    target: &ScheduleTarget,
) -> Result<String, AppError> {
    let path = resolve_project_root(&state.read_pool, project_id).await?;
    resolve_provider(state, project_id, &path.to_string_lossy(), target).await
}

/// Ask placement where this run goes; `Err` text when no machine can take
/// it, recorded on the run instead of running here.
pub(super) async fn place_auto(
    state: &AppState,
    placer: &impl Placer,
    project_id: i64,
    provider: &str,
    target: &ScheduleTarget,
) -> Result<Result<Placed, String>, AppError> {
    let query = PlacementQuery {
        project_id: Some(project_id),
        origin_identity: None,
        provider_id: provider.to_string(),
        model_id: target.model.clone(),
        exclude_unreachable: Vec::new(),
    };
    let answer = placer.place(state, &query).await?;
    let Some(chosen) = answer.chosen.clone() else {
        return Ok(Err(no_eligible_machine(&answer)));
    };
    let entry = answer
        .ranked
        .iter()
        .find(|entry| entry.node_id == chosen.node_id);
    let summary = PlacementSummary {
        node_id: chosen.node_id.clone(),
        name: chosen.name.clone(),
        reasons: entry.map(|entry| entry.reasons.clone()).unwrap_or_default(),
        decided_at: Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
    };
    let here = entry.is_some_and(|entry| entry.is_self);
    Ok(Ok(if here {
        Placed::Here(summary)
    } else {
        Placed::There(chosen.node_id, summary)
    }))
}

/// "No eligible machine: Studio (offline), Laptop (provider_missing)".
fn no_eligible_machine(answer: &PlacementAnswer) -> String {
    let machines = answer
        .ranked
        .iter()
        .map(|entry| {
            let codes = entry
                .exclusions
                .iter()
                .map(|code| {
                    serde_json::to_value(code)
                        .ok()
                        .and_then(|value| value.as_str().map(str::to_string))
                        .unwrap_or_else(|| format!("{code:?}"))
                })
                .collect::<Vec<_>>()
                .join(", ");
            format!("{} ({codes})", entry.name)
        })
        .collect::<Vec<_>>()
        .join("; ");
    format!("No eligible machine for this run: {machines}")
}

/// Auto chose this machine: the ordinary run, with why kept on it.
async fn run_here(
    state: &AppState,
    schedule: &Schedule,
    occurrence: &str,
    summary: &PlacementSummary,
) -> Result<FireOutcome, AppError> {
    let feature_id = match dispatch::run(state, schedule, occurrence).await {
        Ok(feature_id) => feature_id,
        Err(error) => {
            return Ok(FireOutcome::Failed {
                error: error.to_string(),
            })
        }
    };
    keep_summary(&state.write_pool, feature_id, summary).await?;
    Ok(FireOutcome::Delivered { feature_id })
}

async fn is_online(state: &AppState, node_id: &str) -> Result<bool, AppError> {
    Ok(view::online_peer_ids(state).await?.contains(node_id))
}

/// The run as a launch for `node_id`. Its uuid follows from the schedule and
/// the occurrence, so a run retried after a crash finds the launch it queued.
async fn launch_of(
    state: &AppState,
    schedule: &Schedule,
    project_id: i64,
    node_id: &str,
    occurrence: &str,
) -> Result<NewLaunch, AppError> {
    let (remote_url, origin_identity) = project_origin(state, project_id).await?;
    let target = &schedule.target;
    Ok(NewLaunch {
        uuid: launch_uuid(schedule.id, occurrence),
        target_node_id: node_id.to_string(),
        project_id: Some(project_id),
        origin_identity,
        remote_url,
        title: schedule.name.clone(),
        prompt: schedule.prompt.clone(),
        attachments: None,
        branch: branch_of(target),
        provider: target.provider.clone(),
        model: target.model.clone(),
        thinking_level: target.thinking_level.clone(),
        permission_mode: target.permission_mode.clone(),
        access_mode: target.access_mode.clone(),
        placement: None,
        requester: Requester::Node(state.mesh.self_id(&MeshPools::from(state)).await?),
        schedule_id: Some(schedule.id),
    })
}

pub(super) fn launch_uuid(schedule_id: i64, occurrence: &str) -> String {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("cadencr:schedule-launch:{schedule_id}:{occurrence}").as_bytes(),
    )
    .to_string()
}

/// A schedule's worktree choice, as the other machine takes it: a reused
/// branch must be pushed there, a new worktree forks from the pushed base.
pub(super) fn branch_of(target: &ScheduleTarget) -> PeerBranch {
    match target.worktree_mode.as_deref() {
        Some("new") => PeerBranch::NewWorktree {
            base: target.base_branch.clone(),
        },
        Some("reuse") => match &target.reuse_branch {
            Some(branch) => PeerBranch::PushedBranch {
                branch: branch.clone(),
            },
            None => PeerBranch::None,
        },
        _ => PeerBranch::None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::launch_queue::model::LaunchState;
    use crate::domain::mesh::launch_queue::store;
    use crate::domain::mesh::launch_queue::test_support::{mesh, FakePeer, OFFLINE, ONLINE};
    use crate::domain::mesh::placement_query::{PlacedMachine, PlacementEntry};
    use crate::domain::placement::{ExclusionCode, ReasonCode};
    use crate::domain::schedules::machine_target::{
        pause_for_unpaired, record_run_machine, sync_run,
    };
    use crate::domain::schedules::repository::test_support::daily_new_conversation;
    use crate::domain::schedules::repository::{get, insert};

    struct FakePlacer(PlacementAnswer);

    impl Placer for FakePlacer {
        async fn place(
            &self,
            _: &AppState,
            query: &PlacementQuery,
        ) -> Result<PlacementAnswer, AppError> {
            assert_eq!(query.provider_id, "claude_code");
            Ok(self.0.clone())
        }
    }

    fn entry(node_id: &str, name: &str, is_self: bool, eligible: bool) -> PlacementEntry {
        PlacementEntry {
            node_id: node_id.into(),
            name: name.into(),
            is_self,
            eligible,
            reasons: if eligible {
                vec![ReasonCode::HasProject]
            } else {
                vec![]
            },
            exclusions: if eligible {
                vec![]
            } else {
                vec![ExclusionCode::Offline]
            },
            detail: None,
        }
    }

    fn chose(node_id: Option<&str>) -> FakePlacer {
        FakePlacer(PlacementAnswer {
            chosen: node_id.map(|id| PlacedMachine {
                node_id: id.into(),
                name: "devbox".into(),
            }),
            ranked: vec![
                entry(ONLINE, "devbox", false, node_id.is_some()),
                entry(OFFLINE, "laptop", false, false),
            ],
            pinned_node_id: None,
        })
    }

    async fn schedule_on(state: &AppState, project: i64, node: &str) -> Schedule {
        let mut body = daily_new_conversation(project, "09:00");
        body.target.node = Some(node.into());
        body.target.provider = Some("claude_code".into());
        insert(&state.write_pool, body).await.unwrap()
    }

    async fn fire(
        state: &AppState,
        schedule: &Schedule,
        occurrence: &str,
        peer: &FakePeer,
        placer: &FakePlacer,
    ) -> FireOutcome {
        let mesh = Mesh { peer, placer };
        let node = schedule.target.node.clone().unwrap();
        fire_through(state, schedule, &node, occurrence, &mesh)
            .await
            .unwrap()
    }

    async fn queue_of(state: &AppState) -> Vec<(String, LaunchState, Option<i64>)> {
        store::list(&state.read_pool)
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.uuid.clone(), row.state, row.schedule_id))
            .collect()
    }

    #[tokio::test]
    async fn a_run_for_an_online_machine_is_delivered_there() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, ONLINE).await;
        assert_eq!(schedule.target.node.as_deref(), Some(ONLINE));
        let peer = FakePeer::new(vec![]);
        let outcome = fire(&state, &schedule, "occ-1", &peer, &chose(None)).await;
        let FireOutcome::Elsewhere(run) = outcome else {
            panic!("expected a run elsewhere");
        };
        assert_eq!(run.node_id, ONLINE);
        assert_eq!(run.queue_uuid, launch_uuid(schedule.id, "occ-1"));
        assert!(run.conversation_uuid.is_some());
        let requests = peer.requests.lock().unwrap().clone();
        assert_eq!(requests[0].initial_message, "summarise yesterday");
        assert_eq!(
            requests[0].idempotency_key.as_deref(),
            Some(run.queue_uuid.as_str())
        );
        assert_eq!(
            queue_of(&state).await,
            vec![(
                run.queue_uuid.clone(),
                LaunchState::Delivered,
                Some(schedule.id)
            )]
        );
    }

    #[tokio::test]
    async fn a_run_for_an_offline_machine_waits_and_a_newer_one_replaces_it() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let first = fire(&state, &schedule, "occ-1", &peer, &chose(None)).await;
        assert!(matches!(&first, FireOutcome::Elsewhere(run) if run.conversation_uuid.is_none()));
        let second = fire(&state, &schedule, "occ-2", &peer, &chose(None)).await;
        assert!(matches!(second, FireOutcome::Elsewhere(_)));
        assert!(peer.requests.lock().unwrap().is_empty());
        let mut queue = queue_of(&state).await;
        queue.sort_by_key(|(_, state, _)| *state == LaunchState::Waiting);
        assert_eq!(
            queue,
            vec![
                (
                    launch_uuid(schedule.id, "occ-1"),
                    LaunchState::Skipped,
                    Some(schedule.id)
                ),
                (
                    launch_uuid(schedule.id, "occ-2"),
                    LaunchState::Waiting,
                    Some(schedule.id)
                ),
            ]
        );
        // The same occurrence again (a crash mid-run) keeps its launch.
        fire(&state, &schedule, "occ-2", &peer, &chose(None)).await;
        assert_eq!(queue_of(&state).await.len(), 2);
        // A run already sent may exist there: a newer one waits beside it.
        sqlx::query("UPDATE mesh_launch_queue SET sent_at = 'x' WHERE uuid = ?")
            .bind(launch_uuid(schedule.id, "occ-2"))
            .execute(&state.write_pool)
            .await
            .unwrap();
        fire(&state, &schedule, "occ-3", &peer, &chose(None)).await;
        let waiting = queue_of(&state)
            .await
            .into_iter()
            .filter(|(_, state, _)| *state == LaunchState::Waiting)
            .count();
        assert_eq!(waiting, 2);
    }

    #[tokio::test]
    async fn editing_a_schedule_cancels_its_run_not_yet_sent() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        fire(&state, &schedule, "occ-1", &peer, &chose(None)).await;
        crate::domain::mesh::launch_queue::cancel_for_schedule(&state, schedule.id)
            .await
            .unwrap();
        assert_eq!(
            queue_of(&state).await,
            vec![(
                launch_uuid(schedule.id, "occ-1"),
                LaunchState::Cancelled,
                Some(schedule.id)
            )]
        );
    }

    #[tokio::test]
    async fn editing_a_schedule_dismisses_a_failed_run_but_keeps_its_error() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let FireOutcome::Elsewhere(run) =
            fire(&state, &schedule, "occ-1", &peer, &chose(None)).await
        else {
            panic!("expected a queued run");
        };
        record_run_machine(&state.write_pool, schedule.id, Some(&run))
            .await
            .unwrap();
        sqlx::query("UPDATE schedules SET last_status = 'sent', last_run_at = datetime('now')")
            .execute(&state.write_pool)
            .await
            .unwrap();
        *peer.project_error.lock().unwrap() = Some(AppError::coded(
            axum::http::StatusCode::BAD_GATEWAY,
            "MESH_PEER_CLONE_FAILED",
            "no access",
        ));
        deliver::deliver_through(&state, &run.queue_uuid, &peer)
            .await
            .unwrap();
        let failed = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        let error = failed.last_run.unwrap().error;
        assert!(
            error.as_deref().is_some_and(|e| e.contains("no access")),
            "{error:?}"
        );

        crate::domain::mesh::launch_queue::cancel_for_schedule(&state, schedule.id)
            .await
            .unwrap();
        assert_eq!(queue_of(&state).await[0].1, LaunchState::Cancelled);
        let last = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(last.last_run.unwrap().error, error);
    }

    #[tokio::test]
    async fn a_queued_run_records_the_conversation_once_delivered() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let FireOutcome::Elsewhere(run) =
            fire(&state, &schedule, "occ-1", &peer, &chose(None)).await
        else {
            panic!("expected a queued run");
        };
        record_run_machine(&state.write_pool, schedule.id, Some(&run))
            .await
            .unwrap();
        sync_run(&state, &run).await.unwrap();
        let last = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(last.target.node.as_deref(), Some(OFFLINE));
        sqlx::query("UPDATE schedules SET last_status = 'sent', last_run_at = datetime('now')")
            .execute(&state.write_pool)
            .await
            .unwrap();
        deliver::deliver_through(&state, &run.queue_uuid, &peer)
            .await
            .unwrap();
        let last = get(&state.read_pool, schedule.id)
            .await
            .unwrap()
            .unwrap()
            .last_run
            .unwrap();
        assert_eq!(last.node_id.as_deref(), Some(OFFLINE));
        assert_eq!(last.queue_uuid.as_deref(), Some(run.queue_uuid.as_str()));
        assert!(last.conversation_uuid.is_some());
    }

    #[tokio::test]
    async fn auto_runs_where_placement_says_and_keeps_why() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, AUTO_TARGET).await;
        assert_eq!(schedule.target.node.as_deref(), Some(AUTO_TARGET));
        let peer = FakePeer::new(vec![]);
        let outcome = fire(&state, &schedule, "occ-1", &peer, &chose(Some(ONLINE))).await;
        assert!(matches!(&outcome, FireOutcome::Elsewhere(run) if run.node_id == ONLINE));
        let requests = peer.requests.lock().unwrap();
        let placement = requests[0].placement.clone().unwrap();
        assert_eq!(placement.node_id, ONLINE);
        assert_eq!(placement.reasons, vec![ReasonCode::HasProject]);
    }

    #[tokio::test]
    async fn auto_without_an_eligible_machine_fails_the_run_instead_of_running_here() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, AUTO_TARGET).await;
        let peer = FakePeer::new(vec![]);
        let FireOutcome::Failed { error } =
            fire(&state, &schedule, "occ-1", &peer, &chose(None)).await
        else {
            panic!("expected a failed run");
        };
        assert!(error.starts_with("No eligible machine"), "{error}");
        assert!(error.contains("laptop (offline)"), "{error}");
        assert!(queue_of(&state).await.is_empty());
    }

    #[tokio::test]
    async fn an_unpaired_target_pauses_the_schedule_with_its_reason() {
        let (state, project) = mesh().await;
        let at_fire = schedule_on(&state, project, OFFLINE).await;
        let other = schedule_on(&state, project, ONLINE).await;
        sqlx::query("DELETE FROM mesh_nodes WHERE id = ?")
            .bind(OFFLINE)
            .execute(&state.write_pool)
            .await
            .unwrap();
        let peer = FakePeer::new(vec![]);
        let outcome = fire(&state, &at_fire, "occ-1", &peer, &chose(None)).await;
        assert!(matches!(outcome, FireOutcome::Paused));
        let paused = get(&state.read_pool, at_fire.id).await.unwrap().unwrap();
        assert!(!paused.enabled);
        assert!(paused.paused_reason.unwrap().contains("unpaired"));
        assert!(
            queue_of(&state).await.is_empty(),
            "never queued nor run here"
        );

        pause_for_unpaired(&state, ONLINE).await.unwrap();
        let paused = get(&state.read_pool, other.id).await.unwrap().unwrap();
        assert!(!paused.enabled && paused.paused_reason.is_some());
        // Resuming clears the reason.
        let resumed =
            crate::domain::schedules::repository::set_enabled(&state.write_pool, other.id, true)
                .await
                .unwrap();
        assert!(resumed.paused_reason.is_none());
    }

    #[test]
    fn a_schedule_worktree_choice_maps_to_the_other_machine() {
        let mut target = daily_new_conversation(1, "09:00").target;
        assert_eq!(branch_of(&target), PeerBranch::None);
        target.worktree_mode = Some("new".into());
        target.base_branch = Some("main".into());
        assert_eq!(
            branch_of(&target),
            PeerBranch::NewWorktree {
                base: Some("main".into())
            }
        );
        target.worktree_mode = Some("reuse".into());
        target.reuse_branch = Some("feat/x".into());
        assert_eq!(
            branch_of(&target),
            PeerBranch::PushedBranch {
                branch: "feat/x".into()
            }
        );
    }
}
