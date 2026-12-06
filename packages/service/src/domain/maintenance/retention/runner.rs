use sqlx::SqlitePool;

#[cfg(test)]
use super::super::compaction::CompactionError;
use super::super::{
    StorageMaintenanceBroadcaster, StorageMaintenanceEvent, StorageMaintenanceTask,
};
use super::policy::PolicyGuard;
use super::store::{due_features, sweep_started_at};
use super::walk::Walk;

/// What a cleanup sweep did. The caller emits `terminal` once the pages the
/// sweep freed are reclaimed and the runner is released, so the UI never
/// shows a sweep finished while it still holds the runner.
#[derive(Default)]
pub struct CleanupRun {
    pub rewritten: u64,
    pub terminal: Option<StorageMaintenanceEvent>,
}

#[derive(Default)]
pub(super) struct SweepProgress {
    pub total: u64,
    pub processed: u64,
    pub failed: u64,
    pub cancelled: bool,
}

impl SweepProgress {
    fn terminal_event(&self) -> StorageMaintenanceEvent {
        if self.cancelled {
            StorageMaintenanceEvent::Cancelled {
                task: StorageMaintenanceTask::Cleanup,
                completed: self.processed,
                total: self.total,
            }
        } else if self.failed == 0 {
            StorageMaintenanceEvent::Completed {
                task: StorageMaintenanceTask::Cleanup,
                completed: self.processed,
                total: self.total,
            }
        } else {
            StorageMaintenanceEvent::Failed {
                task: StorageMaintenanceTask::Cleanup,
                completed: self.processed.saturating_sub(self.failed),
                total: self.total,
            }
        }
    }
}

/// Compact every feature whose retention window has elapsed.
pub async fn run(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    events: &StorageMaintenanceBroadcaster,
) -> CleanupRun {
    let Some((days, policy)) = PolicyGuard::configured() else {
        return CleanupRun::default();
    };
    run_with_days(read_pool, write_pool, events, days, policy).await
}

async fn run_with_days(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    events: &StorageMaintenanceBroadcaster,
    days: i64,
    mut policy: PolicyGuard,
) -> CleanupRun {
    let plan = async {
        let due = due_features(read_pool, days).await?;
        Ok::<_, sqlx::Error>((due, sweep_started_at(read_pool).await?))
    };
    let (due, started_at) = match plan.await {
        Ok(plan) => plan,
        Err(e) => {
            tracing::warn!("retention: failed to list features due for compaction: {e}");
            return CleanupRun {
                rewritten: 0,
                terminal: Some(StorageMaintenanceEvent::Failed {
                    task: StorageMaintenanceTask::Cleanup,
                    completed: 0,
                    total: 0,
                }),
            };
        }
    };
    if due.is_empty() {
        return CleanupRun::default();
    }

    let mut sweep = SweepProgress {
        total: due.len() as u64,
        ..SweepProgress::default()
    };
    events.emit(StorageMaintenanceEvent::Started {
        task: StorageMaintenanceTask::Cleanup,
        completed: 0,
        total: sweep.total,
    });
    let walk = Walk {
        read_pool,
        write_pool,
        days,
        started_at: &started_at,
    };
    let mut rewritten = 0u64;
    let mut compacted_features = 0u64;
    for feature_id in due {
        if !policy.is_current(days) {
            tracing::info!("retention: policy changed, stopping active sweep");
            sweep.cancelled = true;
            break;
        }
        match walk.feature(feature_id, &mut policy).await {
            Ok(result) => {
                rewritten += result.rewritten;
                // A user can disable retention or increase the quiet period
                // while this feature is being walked. Do not stamp it complete
                // under a policy that is no longer the one they approved.
                let policy_current = policy.is_current(days);
                if result.complete && policy_current {
                    compacted_features += walk.stamp(feature_id, &mut sweep).await;
                } else if !policy_current {
                    tracing::info!("retention: policy changed, stopping active sweep");
                    sweep.cancelled = true;
                    break;
                } else {
                    tracing::info!(
                        feature_id,
                        "retention: feature changed during compaction; leaving it pending"
                    );
                }
            }
            // Leave `compacted_at` unset so the next sweep retries this feature.
            Err(e) => {
                sweep.failed += 1;
                tracing::warn!(feature_id, "retention: compaction failed: {e}");
            }
        }
        sweep.processed += 1;
        events.emit(StorageMaintenanceEvent::Progress {
            task: StorageMaintenanceTask::Cleanup,
            completed: sweep.processed,
            total: sweep.total,
        });
    }

    if rewritten > 0 {
        tracing::info!(
            features = compacted_features,
            rows = rewritten,
            window_days = days,
            "compacted archived features; freed pages are reclaimed after the sweep"
        );
    }
    CleanupRun {
        rewritten,
        terminal: Some(sweep.terminal_event()),
    }
}

pub(super) async fn due_feature_count(pool: &SqlitePool, days: i64) -> Result<u64, sqlx::Error> {
    due_features(pool, days)
        .await
        .map(|features| features.len() as u64)
}

/// Walk one feature outside a sweep. Returns the rows rewritten.
#[cfg(test)]
pub(super) async fn compact_feature_with_policy(
    pool: &SqlitePool,
    feature_id: i64,
    days: i64,
    check: fn(i64) -> bool,
) -> Result<u64, CompactionError> {
    let started_at = sweep_started_at(pool).await?;
    let walk = Walk {
        read_pool: pool,
        write_pool: pool,
        days,
        started_at: &started_at,
    };
    let mut policy = PolicyGuard::testing(check);
    walk.feature(feature_id, &mut policy)
        .await
        .map(|result| result.rewritten)
}

#[cfg(test)]
pub(super) async fn compact_feature(
    pool: &SqlitePool,
    feature_id: i64,
    days: i64,
) -> Result<u64, CompactionError> {
    compact_feature_with_policy(pool, feature_id, days, |_| true).await
}

/// A sweep that emits its own terminal event, as the scheduler does after it.
#[cfg(test)]
pub(super) async fn run_for_test_with_policy(
    pool: &SqlitePool,
    events: &StorageMaintenanceBroadcaster,
    days: i64,
    check: fn(i64) -> bool,
) -> u64 {
    let run = run_with_days(pool, pool, events, days, PolicyGuard::testing(check)).await;
    if let Some(event) = run.terminal {
        events.emit(event);
    }
    run.rewritten
}

#[cfg(test)]
pub(super) async fn run_for_test(
    pool: &SqlitePool,
    events: &StorageMaintenanceBroadcaster,
    days: i64,
) -> u64 {
    run_for_test_with_policy(pool, events, days, |_| true).await
}
