//! The delivery loop: every [`BACKSTOP`], at the next retry time of a
//! waiting launch, at once when woken (a launch was queued or retried, a
//! delivery ended), and on `app/mesh_nodes_changed` (`reachability` or
//! `synced`). Each waiting launch whose machine is online
//! and whose retry time has come is delivered on its own task, at most
//! [`MAX_DELIVERIES`] at a time. A machine that comes back has its launches'
//! backoff lifted. Each pass also takes back the launches whose delivery
//! outlived its lease, and asks the machines online about first prompts
//! still starting when their launch was delivered (`outcome`).

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::Semaphore;

use super::model::LaunchState;
use super::{attachments, deliver, notify, outcome, store};
use crate::domain::mesh::state::{MeshContext, MeshState};
use crate::domain::mesh::view;
use crate::error::AppError;

/// The periodic pass, for what no event announces.
const BACKSTOP: Duration = Duration::from_secs(30);
/// Past a retry time: its launch is due at the pass that follows.
const RETRY_SLACK: Duration = Duration::from_millis(200);
/// Deliveries at once: each holds its attachments and a spawn there.
const MAX_DELIVERIES: usize = 3;
/// How often settled launches are forgotten.
const PURGE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// Requeue what a stopped service left mid-delivery, then run the loop.
pub fn spawn(state: &MeshContext) {
    let state = state.clone();
    tokio::spawn(async move {
        let deliveries = Arc::new(Semaphore::new(MAX_DELIVERIES));
        let mut online = HashSet::new();
        let mut purged_at: Option<Instant> = None;
        let mut requeued = false;
        let mut events = state.node.net().subscribe();
        loop {
            // Until it worked once: nothing of this process delivers yet.
            if !requeued {
                match store::requeue_interrupted(&state.write_pool).await {
                    Ok(uuids) => {
                        requeued = true;
                        waiting_again(&state, uuids);
                    }
                    Err(error) => tracing::warn!(%error, "could not requeue interrupted launches"),
                }
            }
            if purged_at.is_none_or(|at| at.elapsed() >= PURGE_EVERY) {
                purged_at = Some(Instant::now());
                if let Err(error) = purge(&state).await {
                    tracing::warn!(%error, "could not purge settled launches");
                }
            }
            if requeued {
                if let Err(error) = pass(&state, &mut online, &deliveries).await {
                    tracing::warn!(%error, "launch queue pass failed");
                }
            }
            let pause = pause(&state).await;
            let net = state.node.net();
            tokio::select! {
                _ = tokio::time::sleep(pause) => {}
                _ = net.queue_wake.notified() => {}
                event = events.recv() => match event {
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => events = net.subscribe(),
                },
            }
        }
    });
}

/// Until the next retry time of a waiting launch (a machine still syncing
/// is asked again within seconds), [`BACKSTOP`] at most.
async fn pause(state: &MeshState) -> Duration {
    match store::next_retry_at(&state.read_pool).await {
        Ok(next) => pause_until(next.as_deref(), Utc::now()),
        Err(error) => {
            tracing::warn!(%error, "could not read the next launch retry time");
            BACKSTOP
        }
    }
}

fn pause_until(next: Option<&str>, now: DateTime<Utc>) -> Duration {
    let Some(at) = next.and_then(|at| DateTime::parse_from_rfc3339(at).ok()) else {
        return BACKSTOP;
    };
    (at.with_timezone(&Utc) - now)
        .to_std()
        .map_or(RETRY_SLACK, |until| (until + RETRY_SLACK).min(BACKSTOP))
}

/// Forget settled launches, and the attachments only they still held.
async fn purge(state: &MeshState) -> Result<(), AppError> {
    let held = attachments::purge_settled(&state.write_pool).await?;
    attachments::reclaim_later(&state.read_pool, held);
    Ok(())
}

fn waiting_again(state: &MeshState, uuids: Vec<String>) {
    for uuid in uuids {
        notify(state, &uuid, LaunchState::Waiting);
    }
}

/// Take back expired deliveries, lift the backoff of the machines that came
/// back since the last pass, start what is due, then ask about pending
/// first prompts.
async fn pass(
    state: &MeshContext,
    online: &mut HashSet<String>,
    deliveries: &Arc<Semaphore>,
) -> Result<(), AppError> {
    waiting_again(state, store::reclaim_expired(&state.write_pool).await?);
    let now = view::online_peer_ids(state).await?;
    let back: Vec<String> = now.difference(online).cloned().collect();
    store::clear_backoff(&state.write_pool, &back).await?;
    *online = now;
    run_due(state, online, deliveries).await?;
    outcome::check_in_background(state, online.clone());
    Ok(())
}

/// Start a delivery for each due launch whose machine is online, while a
/// slot is free; the rest waits for the wake a finished delivery sends.
async fn run_due(
    state: &MeshContext,
    online: &HashSet<String>,
    deliveries: &Arc<Semaphore>,
) -> Result<(), AppError> {
    for (uuid, target) in store::due(&state.read_pool).await? {
        if !online.contains(&target) {
            continue;
        }
        let Ok(slot) = Arc::clone(deliveries).try_acquire_owned() else {
            break;
        };
        let state = state.clone();
        tokio::spawn(async move {
            if let Err(error) = deliver::deliver(&state, &uuid).await {
                tracing::warn!(%uuid, %error, "queued launch delivery could not be recorded");
            }
            drop(slot);
            state.node.net().wake_queue();
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_loop_wakes_at_the_next_retry_time_within_its_backstop() {
        let now = DateTime::parse_from_rfc3339("2026-12-13T20:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(
            pause_until(Some("2026-12-13T20:00:05Z"), now),
            Duration::from_secs(5) + RETRY_SLACK
        );
        assert_eq!(pause_until(Some("2026-12-13T20:10:00Z"), now), BACKSTOP);
        assert_eq!(pause_until(None, now), BACKSTOP);
    }

    #[tokio::test]
    async fn the_next_retry_time_is_the_nearest_one_still_to_come() {
        use super::super::test_support::{launch, mesh, queued, OFFLINE, ONLINE};
        let (state, project) = mesh().await;
        assert_eq!(store::next_retry_at(&state.read_pool).await.unwrap(), None);
        for (target, at) in [
            (ONLINE, "2999-01-01T00:00:05Z"),
            (OFFLINE, "2999-01-01T00:00:01Z"),
            (OFFLINE, "2000-01-01T00:00:00Z"),
        ] {
            let item = launch(target, project);
            queued(&state, &item).await;
            sqlx::query("UPDATE mesh_launch_queue SET next_attempt_at = ? WHERE uuid = ?")
                .bind(at)
                .bind(&item.uuid)
                .execute(&state.write_pool)
                .await
                .unwrap();
        }
        // An overdue one waits for its machine: no reason to wake for it.
        assert_eq!(
            store::next_retry_at(&state.read_pool)
                .await
                .unwrap()
                .as_deref(),
            Some("2999-01-01T00:00:01Z")
        );
    }
}
