//! Turning two readings of the kernel's counters into a report.

use std::future::Future;
use std::io;
use std::time::Duration;

use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::error::AppError;
use crate::shared::process_usage::{self, UsageSnapshot};

use super::attribution::ProcessOwners;
use super::report::{report, ProcessReport};

/// A CPU figure is an average between two readings. The first request of a
/// series waits this long for its second reading.
const FIRST_WINDOW: Duration = Duration::from_millis(500);
/// A report this recent is served again: a second client polling right after
/// the first one shares it instead of measuring over a few milliseconds.
const REPORT_TTL: Duration = Duration::from_secs(1);
/// Past this, the last reading says what happened a while ago, not now. Longer
/// than the slowest poll of a view that stays open (`PACE_MS` in the desktop's
/// `useFeatureResources.ts`), which would else pay for two readings each time.
const MAX_WINDOW: Duration = Duration::from_secs(20);

/// The last measurement, which the next one is compared with. Nothing runs
/// between two requests.
#[derive(Default)]
pub struct ResourceMonitor {
    last: Mutex<Option<Measurement>>,
}

struct Measurement {
    taken: Instant,
    snapshot: UsageSnapshot,
    report: ProcessReport,
}

impl ResourceMonitor {
    /// Measure the processes `find_owners` returns, or serve the report of a
    /// moment ago. Concurrent requests wait for one another and share it.
    pub(super) async fn report<F, Fut>(&self, find_owners: F) -> Result<ProcessReport, AppError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<ProcessOwners, AppError>>,
    {
        let mut last = self.last.lock().await;
        if let Some(recent) = last.as_ref().filter(|m| m.taken.elapsed() < REPORT_TTL) {
            return Ok(recent.report.clone());
        }
        let owners = find_owners().await?;
        let pids: Vec<i32> = owners.keys().copied().collect();
        let previous = match last.take().filter(|m| m.taken.elapsed() < MAX_WINDOW) {
            Some(measurement) => measurement.snapshot,
            None if pids.is_empty() => UsageSnapshot::default(),
            None => {
                let first = process_usage::usage(&pids).await.map_err(measure_error)?;
                tokio::time::sleep(FIRST_WINDOW).await;
                first
            }
        };
        let snapshot = process_usage::usage(&pids).await.map_err(measure_error)?;
        let names = process_usage::names(&pids).await.map_err(measure_error)?;
        let report = report(&owners, &names, &previous, &snapshot);
        *last = Some(Measurement {
            taken: Instant::now(),
            snapshot,
            report: report.clone(),
        });
        Ok(report)
    }
}

#[track_caller]
fn measure_error(error: io::Error) -> AppError {
    AppError::internal(format!("Failed to measure processes: {error}"))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::resources::models::ResourceSource;

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[tokio::test]
    async fn concurrent_requests_share_one_measure_of_a_live_process() {
        let monitor = ResourceMonitor::default();
        let measures = AtomicUsize::new(0);
        let pid = i32::try_from(std::process::id()).unwrap();
        let request = || {
            monitor.report(|| async {
                measures.fetch_add(1, Ordering::SeqCst);
                Ok(ProcessOwners::from([(pid, (7, ResourceSource::Agent))]))
            })
        };

        let (first, second) = tokio::join!(request(), request());

        let first = first.unwrap();
        assert_eq!(first, second.unwrap());
        assert_eq!(measures.load(Ordering::SeqCst), 1);
        assert_eq!(first[&7][0].pid, pid);
        assert!(first[&7][0].memory_bytes > 0);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[tokio::test(start_paused = true)]
    async fn a_report_is_shared_for_a_moment_then_compared_with_until_it_is_too_old() {
        let monitor = ResourceMonitor::default();
        let measures = AtomicUsize::new(0);
        let pid = i32::try_from(std::process::id()).unwrap();
        // How long the request made after `idle` waited, and the measures so far.
        let request_after = async |idle: Duration| {
            tokio::time::advance(idle).await;
            let asked = Instant::now();
            monitor
                .report(|| async {
                    measures.fetch_add(1, Ordering::SeqCst);
                    Ok(ProcessOwners::from([(pid, (7, ResourceSource::Agent))]))
                })
                .await
                .unwrap();
            (
                asked.elapsed() >= FIRST_WINDOW,
                measures.load(Ordering::SeqCst),
            )
        };

        assert_eq!(request_after(Duration::ZERO).await, (true, 1));
        assert_eq!(request_after(REPORT_TTL / 2).await, (false, 1));
        assert_eq!(request_after(REPORT_TTL).await, (false, 2));
        assert_eq!(request_after(MAX_WINDOW).await, (true, 3));
    }

    #[tokio::test]
    async fn a_failed_listing_is_reported_and_the_next_request_measures_again() {
        let monitor = ResourceMonitor::default();
        let failed = monitor
            .report(|| async { Err(AppError::internal("busy")) })
            .await;
        assert!(failed.is_err());
        let empty = monitor.report(|| async { Ok(ProcessOwners::new()) }).await;
        assert_eq!(empty.unwrap(), ProcessReport::new());
    }
}
