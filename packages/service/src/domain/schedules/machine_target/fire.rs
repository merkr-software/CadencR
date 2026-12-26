//! One run of a schedule that targets another machine (or Auto).

use chrono::Utc;

use super::run_target::{self, launch_uuid, queued_run, RunFence};
use super::{pause_with_reason, unpaired_reason, RemoteRun, AUTO_TARGET};
use crate::app_state::AppState;
use crate::domain::features::placement::{keep_summary, PlacementSummary};
use crate::domain::mesh::launch_origin::project_origin;
use crate::domain::mesh::launch_queue::model::{NewLaunch, Requester};
use crate::domain::mesh::launch_queue::{announce_scheduled, hold_scheduled};
use crate::domain::mesh::peers;
use crate::domain::mesh::placement_query::{PlacementAnswer, PlacementQuery};
use crate::domain::mesh::placement_routes::place;
use crate::domain::mesh::session_wire::PeerBranch;
use crate::domain::projects::service::resolve_project_root;
use crate::domain::schedules::dispatch;
use crate::domain::schedules::fire::FireOutcome;
use crate::domain::schedules::models::{Schedule, ScheduleTarget};
use crate::domain::schedules::repository::RunBy;
use crate::domain::schedules::runtime::run_provider;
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

/// The placement endpoint's own answer, asked on nobody's behalf: a
/// schedule has no requesting machine, so this one gets no preference over
/// a less busy peer (`placement_routes::place`, `Requester::Nobody`).
pub(super) struct LivePlacer;

impl Placer for LivePlacer {
    async fn place(
        &self,
        state: &AppState,
        query: &PlacementQuery,
    ) -> Result<PlacementAnswer, AppError> {
        place(&state.mesh, query).await
    }
}

/// The mesh a run asks where to go.
pub(super) struct Mesh<'a, L: Placer> {
    pub(super) placer: &'a L,
}

/// Fire `schedule`, whose target is `node` (a machine id or `auto`): a
/// timer run under its `claim`, or a manual run.
pub async fn fire_elsewhere(
    state: &AppState,
    schedule: &Schedule,
    node: &str,
    run: &Run<'_>,
) -> FireOutcome {
    let mesh = Mesh {
        placer: &LivePlacer,
    };
    fire_through(state, schedule, node, run, &mesh)
        .await
        .unwrap_or_else(|error| FireOutcome::Failed {
            error: error.to_string(),
        })
}

/// One run of a schedule.
pub struct Run<'a> {
    pub occurrence: &'a str,
    /// The timer under its claim, or the user.
    pub by: RunBy<'a>,
}

/// Where a run goes, once decided.
enum Chosen {
    /// This machine (Auto chose it), with why when placement was asked.
    Here(Option<PlacementSummary>),
    There {
        node_id: String,
        provider: Option<String>,
        placement: Option<PlacementSummary>,
    },
    /// No machine can take it: the run fails with this.
    Failed(String),
    /// The schedule changed since the run was claimed.
    Superseded,
}

/// The run is queued for its machine, and the queue delivers it as it
/// delivers every launch (three at a time): at once when that machine is
/// online, later otherwise.
pub(super) async fn fire_through(
    state: &AppState,
    schedule: &Schedule,
    node: &str,
    run: &Run<'_>,
    mesh: &Mesh<'_, impl Placer>,
) -> Result<FireOutcome, AppError> {
    let project_id = schedule
        .target
        .project_id
        .ok_or_else(|| AppError::internal(format!("schedule {} has no project", schedule.id)))?;
    let me = state.mesh.node.self_id(&state.mesh.pools()).await?;
    if let Some(queued) = queued_run(state, &me, schedule.id, run.occurrence).await? {
        state.mesh.node.net().wake_queue();
        return Ok(FireOutcome::Elsewhere(queued));
    }
    let (node_id, provider, placement) =
        match choose(state, schedule, node, run, mesh.placer, &me).await? {
            Chosen::Here(summary) => return run_here(state, schedule, run, summary).await,
            Chosen::There {
                node_id,
                provider,
                placement,
            } => (node_id, provider, placement),
            Chosen::Failed(error) => return Ok(FireOutcome::Failed { error }),
            Chosen::Superseded => return Ok(FireOutcome::Superseded),
        };
    let fence = RunFence {
        schedule_id: schedule.id,
        by: run.by,
    };
    if peers::get(&state.read_pool, &node_id).await?.is_none() {
        let reason = unpaired_reason(&state.read_pool, &node_id).await?;
        if pause_with_reason(&state.write_pool, &fence, &reason).await? {
            return Ok(FireOutcome::Paused);
        }
        return Ok(FireOutcome::Superseded);
    }
    let at = LaunchAt {
        me: &me,
        node_id: &node_id,
        project_id,
        occurrence: run.occurrence,
    };
    let launch = NewLaunch {
        provider,
        placement,
        ..launch_of(state, schedule, &at).await?
    };
    if !queue_run(state, &launch, &fence).await? {
        return Ok(FireOutcome::Superseded);
    }
    state.mesh.node.net().wake_queue();
    Ok(FireOutcome::Elsewhere(RemoteRun {
        node_id,
        queue_uuid: launch.uuid,
        conversation_uuid: None,
    }))
}

/// Hold the run's launch for its machine. `false` when `fence` no longer holds
/// (the schedule was edited, paused or deleted since the run was claimed):
/// nothing is queued.
async fn queue_run(
    state: &AppState,
    launch: &NewLaunch,
    fence: &RunFence<'_>,
) -> Result<bool, AppError> {
    let mut tx = state.write_pool.begin().await?;
    if !fence.holds(&mut tx).await? {
        return Ok(false);
    }
    let skipped = hold_scheduled(&mut tx, fence.schedule_id, launch).await?;
    tx.commit().await?;
    announce_scheduled(&state.mesh, launch, skipped.as_deref());
    Ok(true)
}

/// Where the run goes: its machine, or for Auto the one an earlier attempt
/// of this timer run chose, else placement's choice, remembered before it
/// runs anywhere.
async fn choose(
    state: &AppState,
    schedule: &Schedule,
    node: &str,
    run: &Run<'_>,
    placer: &impl Placer,
    me: &str,
) -> Result<Chosen, AppError> {
    if node != AUTO_TARGET {
        return Ok(Chosen::There {
            node_id: node.to_string(),
            provider: schedule.target.provider.clone(),
            placement: None,
        });
    }
    let project_id = schedule.target.project_id.unwrap_or_default();
    let provider = effective_provider(state, project_id, &schedule.target).await?;
    let earlier = match run.by.claim() {
        Some(claim) => {
            run_target::chosen(&state.read_pool, schedule.id, run.occurrence, claim).await?
        }
        None => None,
    };
    let (node_id, placement) = match earlier {
        Some(node_id) => (node_id, None),
        None => match place_auto(state, placer, project_id, &provider, &schedule.target).await? {
            Ok(Placed::Here(summary)) => (me.to_string(), Some(summary)),
            Ok(Placed::There(node_id, summary)) => (node_id, Some(summary)),
            Err(error) => return Ok(Chosen::Failed(error)),
        },
    };
    if let Some(claim) = run.by.claim() {
        let remembered = run_target::remember(
            &state.write_pool,
            schedule.id,
            claim,
            run.occurrence,
            &node_id,
        )
        .await?;
        if !remembered {
            return Ok(Chosen::Superseded);
        }
    }
    Ok(if node_id == me {
        Chosen::Here(placement)
    } else {
        Chosen::There {
            node_id,
            provider: Some(provider),
            placement,
        }
    })
}

pub(super) async fn effective_provider(
    state: &AppState,
    project_id: i64,
    target: &ScheduleTarget,
) -> Result<String, AppError> {
    let path = resolve_project_root(&state.read_pool, project_id).await?;
    run_provider(state, project_id, &path.to_string_lossy(), target).await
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
    run: &Run<'_>,
    summary: Option<PlacementSummary>,
) -> Result<FireOutcome, AppError> {
    let feature_id = match dispatch::run(state, schedule, run.occurrence).await {
        Ok(feature_id) => feature_id,
        Err(error) => {
            return Ok(FireOutcome::Failed {
                error: error.to_string(),
            })
        }
    };
    if let Some(summary) = summary {
        keep_summary(&state.write_pool, feature_id, &summary).await?;
    }
    Ok(FireOutcome::Delivered { feature_id })
}

/// Where a run's launch goes, and which run it is.
struct LaunchAt<'a> {
    /// This machine, which queues it.
    me: &'a str,
    node_id: &'a str,
    project_id: i64,
    occurrence: &'a str,
}

/// The run as a launch for its machine.
async fn launch_of(
    state: &AppState,
    schedule: &Schedule,
    at: &LaunchAt<'_>,
) -> Result<NewLaunch, AppError> {
    let (remote_url, origin_identity) = project_origin(&state.mesh, at.project_id).await?;
    let target = &schedule.target;
    Ok(NewLaunch {
        uuid: launch_uuid(at.me, schedule.id, at.occurrence),
        target_node_id: at.node_id.to_string(),
        project_id: Some(at.project_id),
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
        requester: Requester::Node(at.me.to_string()),
        schedule_id: Some(schedule.id),
    })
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
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use crate::domain::mesh::launch_queue::deliver;
    use crate::domain::mesh::launch_queue::model::{Delivery, LaunchState};
    use crate::domain::mesh::launch_queue::store;
    use crate::domain::mesh::launch_queue::test_support::{FakePeer, OFFLINE, ONLINE};
    use crate::domain::mesh::launch_queue::{announce_schedule_launches, test_support};
    use crate::domain::mesh::placement_query::{
        decide, PeerProject, PlacedMachine, PlacementEntry, Requester,
    };
    use crate::domain::mesh::wire::LoadAdvert;
    use crate::domain::schedules::machine_target::test_support::mesh;
    use crate::domain::schedules::machine_target::{pause_for_unpaired, sync_run};
    use crate::domain::schedules::repository::test_support::daily_new_conversation;
    use crate::domain::schedules::repository::{self, claim_due, get, insert, RunClaim};
    use crate::domain::{features::placement::ReasonCode, mesh::placement::ExclusionCode};

    struct FakePlacer {
        answer: PlacementAnswer,
        /// Placement must not be asked: the run already went somewhere.
        refuse: AtomicBool,
    }

    impl Placer for FakePlacer {
        async fn place(
            &self,
            _: &AppState,
            query: &PlacementQuery,
        ) -> Result<PlacementAnswer, AppError> {
            assert!(!self.refuse.load(Ordering::SeqCst), "placement asked again");
            assert_eq!(query.provider_id, "claude_code");
            Ok(self.answer.clone())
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
        FakePlacer {
            answer: PlacementAnswer {
                chosen: node_id.map(|id| PlacedMachine {
                    node_id: id.into(),
                    name: "devbox".into(),
                }),
                ranked: vec![
                    entry(ONLINE, "devbox", false, node_id.is_some()),
                    entry(OFFLINE, "laptop", false, false),
                ],
                pinned_node_id: None,
            },
            refuse: AtomicBool::new(false),
        }
    }

    fn never_asked() -> FakePlacer {
        let placer = chose(Some(ONLINE));
        placer.refuse.store(true, Ordering::SeqCst);
        placer
    }

    async fn schedule_on(state: &AppState, project: i64, node: &str) -> Schedule {
        let mut body = daily_new_conversation(project, "09:00");
        body.target.node = Some(node.into());
        body.target.provider = Some("claude_code".into());
        insert(&state.write_pool, body).await.unwrap()
    }

    async fn me(state: &AppState) -> String {
        state.mesh.node.self_id(&state.mesh.pools()).await.unwrap()
    }

    /// The scheduler's claim on `schedule`, made due.
    async fn claimed(state: &AppState, schedule: &Schedule) -> RunClaim {
        sqlx::query("UPDATE schedules SET next_run_at = '2000-01-01 09:00:00' WHERE id = ?")
            .bind(schedule.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        let claimed = claim_due(&state.write_pool).await.unwrap().unwrap();
        assert_eq!(claimed.schedule.id, schedule.id);
        claimed.claim
    }

    /// A manual run, from the schedule's revision now (0 once deleted).
    async fn manual(state: &AppState, id: i64) -> RunBy<'static> {
        let revision = repository::revision(&state.read_pool, id).await.unwrap();
        RunBy::Manual {
            revision: revision.unwrap_or(0),
        }
    }

    async fn fire_run(
        state: &AppState,
        schedule: &Schedule,
        occurrence: &str,
        claim: Option<&RunClaim>,
        placer: &FakePlacer,
    ) -> FireOutcome {
        let mesh = Mesh { placer };
        let node = schedule.target.node.clone().unwrap();
        let by = match claim {
            Some(claim) => RunBy::Timer(claim),
            None => manual(state, schedule.id).await,
        };
        let run = Run { occurrence, by };
        fire_through(state, schedule, &node, &run, &mesh)
            .await
            .unwrap()
    }

    async fn fire(
        state: &AppState,
        schedule: &Schedule,
        occurrence: &str,
        placer: &FakePlacer,
    ) -> FireOutcome {
        fire_run(state, schedule, occurrence, None, placer).await
    }

    async fn queue_of(state: &AppState) -> Vec<(String, LaunchState, Option<i64>)> {
        store::list(&state.read_pool)
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.uuid.clone(), row.state, row.schedule_id))
            .collect()
    }

    fn elsewhere(outcome: FireOutcome) -> RemoteRun {
        match outcome {
            FireOutcome::Elsewhere(run) => run,
            _ => panic!("expected a run elsewhere"),
        }
    }

    /// S22: a run for an online machine is queued like any launch, and the
    /// queue's delivery (with its limit) takes it there.
    #[tokio::test]
    async fn a_run_for_an_online_machine_is_queued_then_delivered_there() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, ONLINE).await;
        let peer = FakePeer::new(vec![]);
        let run = elsewhere(fire(&state, &schedule, "occ-1", &chose(None)).await);
        assert_eq!(run.node_id, ONLINE);
        assert_eq!(
            run.queue_uuid,
            launch_uuid(&me(&state).await, schedule.id, "occ-1")
        );
        assert!(
            peer.requests.lock().unwrap().is_empty(),
            "not sent by the fire"
        );
        assert_eq!(
            queue_of(&state).await,
            vec![(
                run.queue_uuid.clone(),
                LaunchState::Waiting,
                Some(schedule.id)
            )]
        );

        let delivered = deliver::deliver_through(&state.mesh_context(), &run.queue_uuid, &peer)
            .await
            .unwrap();
        assert!(matches!(delivered, Delivery::Delivered { .. }));
        let requests = peer.requests.lock().unwrap().clone();
        assert_eq!(requests[0].initial_message, "summarise yesterday");
        assert_eq!(
            requests[0].idempotency_key.as_deref(),
            Some(run.queue_uuid.as_str())
        );
    }

    #[tokio::test]
    async fn a_run_for_an_offline_machine_waits_and_a_newer_one_replaces_it() {
        let (state, project) = mesh().await;
        let me = me(&state).await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let first = elsewhere(fire(&state, &schedule, "occ-1", &chose(None)).await);
        assert!(first.conversation_uuid.is_none());
        elsewhere(fire(&state, &schedule, "occ-2", &chose(None)).await);
        let mut queue = queue_of(&state).await;
        queue.sort_by_key(|(_, state, _)| *state == LaunchState::Waiting);
        assert_eq!(
            queue,
            vec![
                (
                    launch_uuid(&me, schedule.id, "occ-1"),
                    LaunchState::Skipped,
                    Some(schedule.id)
                ),
                (
                    launch_uuid(&me, schedule.id, "occ-2"),
                    LaunchState::Waiting,
                    Some(schedule.id)
                ),
            ]
        );
        // The same occurrence again (a crash mid-run) keeps its launch.
        fire(&state, &schedule, "occ-2", &chose(None)).await;
        assert_eq!(queue_of(&state).await.len(), 2);
        // A run already sent may exist there: a newer one waits beside it.
        sqlx::query("UPDATE mesh_launch_queue SET sent_at = 'x' WHERE uuid = ?")
            .bind(launch_uuid(&me, schedule.id, "occ-2"))
            .execute(&state.write_pool)
            .await
            .unwrap();
        fire(&state, &schedule, "occ-3", &chose(None)).await;
        let waiting = queue_of(&state)
            .await
            .into_iter()
            .filter(|(_, state, _)| *state == LaunchState::Waiting)
            .count();
        assert_eq!(waiting, 2);
    }

    /// S10: a launch queued before the machine was part of its key is still
    /// found when its run is retried.
    #[tokio::test]
    async fn a_run_queued_under_the_old_key_is_found_again() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let mut legacy = test_support::launch(OFFLINE, project);
        legacy.uuid = uuid::Uuid::new_v5(
            &uuid::Uuid::NAMESPACE_URL,
            format!("cadencr:schedule-launch:{}:occ-1", schedule.id).as_bytes(),
        )
        .to_string();
        legacy.schedule_id = Some(schedule.id);
        test_support::queued(&state.mesh, &legacy).await;

        let run = elsewhere(fire(&state, &schedule, "occ-1", &never_asked()).await);
        assert_eq!(run.queue_uuid, legacy.uuid);
        assert_eq!(queue_of(&state).await.len(), 1);
    }

    /// S7: an edit, a pause or a deletion committed while a claimed run
    /// was on its way leaves that run nothing to queue.
    #[tokio::test]
    async fn a_run_claimed_before_the_schedule_changed_queues_nothing() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;

        let claim = claimed(&state, &schedule).await;
        let mut edit = daily_new_conversation(project, "10:00");
        edit.target.node = Some(OFFLINE.into());
        repository::update(&state.write_pool, schedule.id, edit)
            .await
            .unwrap();
        let outcome = fire_run(&state, &schedule, "occ-1", Some(&claim), &chose(None)).await;
        assert!(matches!(outcome, FireOutcome::Superseded));
        assert!(queue_of(&state).await.is_empty());
        repository::drop_claim(&state.write_pool, schedule.id, &claim.token)
            .await
            .unwrap();

        let claim = claimed(&state, &schedule).await;
        repository::set_enabled(&state.write_pool, schedule.id, false)
            .await
            .unwrap();
        let outcome = fire_run(&state, &schedule, "occ-2", Some(&claim), &chose(None)).await;
        assert!(matches!(outcome, FireOutcome::Superseded));

        let deleted = repository::delete(&state.write_pool, schedule.id)
            .await
            .unwrap();
        assert!(deleted.deleted);
        // Even a manual run cannot queue for a deleted schedule (no launch
        // left with a NULL schedule).
        let outcome = fire(&state, &schedule, "manual:1", &chose(None)).await;
        assert!(matches!(outcome, FireOutcome::Superseded));
        assert!(queue_of(&state).await.is_empty());
    }

    /// Edits the schedule while it places the run, as a user would during
    /// a slow placement.
    struct EditingPlacer(FakePlacer, i64);

    impl Placer for EditingPlacer {
        async fn place(
            &self,
            state: &AppState,
            query: &PlacementQuery,
        ) -> Result<PlacementAnswer, AppError> {
            repository::set_enabled(&state.write_pool, self.1, false)
                .await
                .unwrap();
            self.0.place(state, query).await
        }
    }

    /// S7: a manual run holds the revision it started from too.
    #[tokio::test]
    async fn a_manual_run_of_a_schedule_edited_meanwhile_queues_nothing() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, AUTO_TARGET).await;
        let placer = EditingPlacer(chose(Some(ONLINE)), schedule.id);
        let mesh = Mesh { placer: &placer };
        let run = Run {
            occurrence: "manual:1",
            by: manual(&state, schedule.id).await,
        };
        let outcome = fire_through(&state, &schedule, AUTO_TARGET, &run, &mesh)
            .await
            .unwrap();
        assert!(matches!(outcome, FireOutcome::Superseded));
        assert!(queue_of(&state).await.is_empty());
    }

    /// S7: the edit cancels the run queued before it in its own commit.
    #[tokio::test]
    async fn editing_a_schedule_cancels_its_run_not_yet_sent() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let run = elsewhere(fire(&state, &schedule, "occ-1", &chose(None)).await);
        let mut edit = daily_new_conversation(project, "10:00");
        edit.target.node = Some(OFFLINE.into());
        let saved = repository::update(&state.write_pool, schedule.id, edit)
            .await
            .unwrap();
        assert_eq!(saved.launches.cancelled, vec![run.queue_uuid.clone()]);
        assert_eq!(
            queue_of(&state).await,
            vec![(run.queue_uuid, LaunchState::Cancelled, Some(schedule.id))]
        );
        announce_schedule_launches(&state.mesh_context(), &saved.launches)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn editing_a_schedule_dismisses_a_failed_run_but_keeps_its_error() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let peer = FakePeer::new(vec![]);
        let run = elsewhere(fire(&state, &schedule, "occ-1", &chose(None)).await);
        repository::record_manual_run(
            &state.write_pool,
            schedule.id,
            "sent",
            None,
            None,
            Some(&run),
        )
        .await
        .unwrap();
        *peer.project_error.lock().unwrap() = Some(AppError::coded(
            axum::http::StatusCode::BAD_GATEWAY,
            "MESH_PEER_CLONE_FAILED",
            "no access",
        ));
        deliver::deliver_through(&state.mesh_context(), &run.queue_uuid, &peer)
            .await
            .unwrap();
        let failed = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        let error = failed.last_run.unwrap().error;
        assert!(
            error.as_deref().is_some_and(|e| e.contains("no access")),
            "{error:?}"
        );

        let saved = repository::set_enabled(&state.write_pool, schedule.id, false)
            .await
            .unwrap();
        assert_eq!(saved.launches.dismissed, vec![run.queue_uuid.clone()]);
        announce_schedule_launches(&state.mesh_context(), &saved.launches)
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
        let run = elsewhere(fire(&state, &schedule, "occ-1", &chose(None)).await);
        repository::record_manual_run(
            &state.write_pool,
            schedule.id,
            "sent",
            None,
            None,
            Some(&run),
        )
        .await
        .unwrap();
        sync_run(&state, &run).await.unwrap();
        let last = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert_eq!(last.target.node.as_deref(), Some(OFFLINE));
        deliver::deliver_through(&state.mesh_context(), &run.queue_uuid, &peer)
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
        let run = elsewhere(fire(&state, &schedule, "occ-1", &chose(Some(ONLINE))).await);
        assert_eq!(run.node_id, ONLINE);
        let row = store::get(&state.read_pool, &run.queue_uuid)
            .await
            .unwrap()
            .unwrap();
        let placement = row.placement().unwrap().unwrap();
        assert_eq!(placement.node_id, ONLINE);
        assert_eq!(placement.reasons, vec![ReasonCode::HasProject]);
    }

    /// The real ranking for `requester`, every online peer holding the
    /// project as this machine does.
    struct Ranking(Requester);

    impl Placer for Ranking {
        async fn place(
            &self,
            state: &AppState,
            query: &PlacementQuery,
        ) -> Result<PlacementAnswer, AppError> {
            decide(&state.mesh, query, self.0, |_, _| {
                std::future::ready(PeerProject::Present)
            })
            .await
        }
    }

    /// S19: a schedule asks on nobody's behalf, so this machine busy with
    /// two turns does not win over an idle peer that holds the project
    /// too; asked by this machine's desktop, it would.
    #[tokio::test]
    async fn auto_runs_on_an_idle_peer_rather_than_a_busy_machine_here() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, AUTO_TARGET).await;
        let owner = Default::default();
        for session in [1, 2] {
            state
                .conversations
                .active_turns
                .begin_turn(session, &owner)
                .await;
        }
        let idle = LoadAdvert {
            running_agents: 0,
            max_parallel: None,
            on_battery: None,
        };
        state.mesh.node.net().loads.record(ONLINE, Some(&idle));
        let place = |requester| {
            let (state, target) = (state.clone(), schedule.target.clone());
            async move {
                let placer = Ranking(requester);
                place_auto(&state, &placer, project, "claude_code", &target)
                    .await
                    .unwrap()
                    .unwrap()
            }
        };
        let Placed::There(node_id, summary) = place(Requester::Nobody).await else {
            panic!("the busy machine here won");
        };
        assert_eq!(node_id, ONLINE);
        assert!(
            summary.reasons.contains(&ReasonCode::LessLoaded),
            "{summary:?}"
        );
        assert!(matches!(
            place(Requester::ThisMachine).await,
            Placed::Here(_)
        ));
    }

    /// S8: an Auto occurrence retried after a crash goes where its first
    /// attempt went, without asking placement again: to its queued launch,
    /// or to the machine it chose before queueing anything.
    #[tokio::test]
    async fn an_auto_occurrence_retried_after_a_crash_keeps_its_machine() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, AUTO_TARGET).await;
        let claim = claimed(&state, &schedule).await;
        let first = elsewhere(
            fire_run(
                &state,
                &schedule,
                "occ-1",
                Some(&claim),
                &chose(Some(ONLINE)),
            )
            .await,
        );
        assert_eq!(first.node_id, ONLINE);
        // The service stopped before recording the run; the retry would
        // place it elsewhere (this machine, say) if it asked.
        let again =
            elsewhere(fire_run(&state, &schedule, "occ-1", Some(&claim), &never_asked()).await);
        assert_eq!(again, first);
        assert_eq!(queue_of(&state).await.len(), 1);

        // Stopped after choosing, before queueing: the choice is kept.
        sqlx::query(
            "UPDATE schedules SET run_occurrence = 'occ-2', run_revision = revision,
                run_node_id = ? WHERE id = ?",
        )
        .bind(OFFLINE)
        .bind(schedule.id)
        .execute(&state.write_pool)
        .await
        .unwrap();
        let chosen =
            elsewhere(fire_run(&state, &schedule, "occ-2", Some(&claim), &never_asked()).await);
        assert_eq!(chosen.node_id, OFFLINE);
    }

    #[tokio::test]
    async fn auto_without_an_eligible_machine_fails_the_run_instead_of_running_here() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, AUTO_TARGET).await;
        let FireOutcome::Failed { error } = fire(&state, &schedule, "occ-1", &chose(None)).await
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
        let outcome = fire(&state, &at_fire, "occ-1", &chose(None)).await;
        assert!(matches!(outcome, FireOutcome::Paused));
        let paused = get(&state.read_pool, at_fire.id).await.unwrap().unwrap();
        assert!(!paused.enabled);
        // Its record is gone: only its id is left to name it.
        let reason = paused.paused_reason.unwrap();
        assert!(
            reason.contains("unpaired") && reason.contains(OFFLINE),
            "{reason}"
        );
        assert!(
            queue_of(&state).await.is_empty(),
            "never queued nor run here"
        );

        pause_for_unpaired(&state, ONLINE).await.unwrap();
        let paused = get(&state.read_pool, other.id).await.unwrap().unwrap();
        assert!(!paused.enabled);
        // Named as the user knew it, not by its id.
        let reason = paused.paused_reason.unwrap();
        assert!(
            reason.contains("devbox") && !reason.contains(ONLINE),
            "{reason}"
        );
        // Resuming clears the reason.
        let resumed = repository::set_enabled(&state.write_pool, other.id, true)
            .await
            .unwrap()
            .schedule;
        assert!(resumed.paused_reason.is_none());
    }

    /// A run that read the schedule before the user redirected it (or whose
    /// claim another pass took over) finds its old machine unpaired: it
    /// leaves the schedule running, as the user set it.
    #[tokio::test]
    async fn a_stale_run_never_pauses_a_redirected_schedule() {
        let (state, project) = mesh().await;
        let schedule = schedule_on(&state, project, OFFLINE).await;
        let stale = manual(&state, schedule.id).await;
        let claim = claimed(&state, &schedule).await;
        sqlx::query("DELETE FROM mesh_nodes WHERE id = ?")
            .bind(OFFLINE)
            .execute(&state.write_pool)
            .await
            .unwrap();
        let fire_by = |by| {
            let state = state.clone();
            let schedule = schedule.clone();
            async move {
                let run = Run {
                    occurrence: "occ-1",
                    by,
                };
                let placer = chose(None);
                let mesh = Mesh { placer: &placer };
                fire_through(&state, &schedule, OFFLINE, &run, &mesh)
                    .await
                    .unwrap()
            }
        };
        // The timer's claim was taken over by another pass.
        sqlx::query("UPDATE schedules SET claim_token = 'newer' WHERE id = ?")
            .bind(schedule.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        let outcome = fire_by(RunBy::Timer(&claim)).await;
        assert!(matches!(outcome, FireOutcome::Superseded));
        // The user redirected it while a Run now was out.
        let mut edit = daily_new_conversation(project, "09:00");
        edit.target.node = Some(ONLINE.into());
        edit.target.provider = Some("claude_code".into());
        repository::update(&state.write_pool, schedule.id, edit)
            .await
            .unwrap();
        let outcome = fire_by(stale).await;
        assert!(matches!(outcome, FireOutcome::Superseded));
        let after = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert!(after.enabled);
        assert!(after.paused_reason.is_none());
        assert_eq!(after.target.node.as_deref(), Some(ONLINE));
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
