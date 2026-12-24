//! Turning measured processes into what each conversation runs.

use std::collections::{BTreeMap, HashMap};

use crate::shared::process_usage::UsageSnapshot;

use super::attribution::ProcessOwners;
use super::models::ProcessResources;

/// Live processes by conversation id.
pub(super) type ProcessReport = BTreeMap<i64, Vec<ProcessResources>>;

/// Processes that exited before `current` was read are left out.
pub(super) fn report(
    owners: &ProcessOwners,
    names: &HashMap<i32, String>,
    previous: &UsageSnapshot,
    current: &UsageSnapshot,
) -> ProcessReport {
    let mut report = ProcessReport::new();
    for (pid, (feature_id, source)) in owners {
        let (Some(usage), Some(name)) = (current.processes.get(pid), names.get(pid)) else {
            continue;
        };
        report
            .entry(*feature_id)
            .or_default()
            .push(ProcessResources {
                pid: *pid,
                name: name.clone(),
                source: *source,
                cpu_percent: current.cpu_since(previous, *pid) * 100.0,
                memory_bytes: usage.memory_bytes,
            });
    }
    for processes in report.values_mut() {
        processes.sort_unstable_by_key(|process| process.pid);
    }
    report
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::domain::resources::models::ResourceSource;
    use crate::shared::process_usage::ProcessUsage;

    const MEGABYTE: u64 = 1 << 20;

    fn snapshot(at: u64, processes: &[(i32, u64, u64)]) -> UsageSnapshot {
        UsageSnapshot {
            at: Duration::from_secs(at),
            processes: processes
                .iter()
                .map(|&(pid, cpu, megabytes)| {
                    let usage = ProcessUsage {
                        started: Duration::ZERO,
                        cpu: Duration::from_secs(cpu),
                        memory_bytes: megabytes * MEGABYTE,
                    };
                    (pid, usage)
                })
                .collect(),
        }
    }

    #[test]
    fn each_live_process_is_listed_under_its_conversation() {
        let owners = ProcessOwners::from([
            (1, (7, ResourceSource::Agent)),
            (2, (7, ResourceSource::AgentChild)),
            (4, (9, ResourceSource::Terminal)),
            // Exited before the second reading.
            (5, (9, ResourceSource::Terminal)),
        ]);
        let names = HashMap::from([
            (1, "claude".to_string()),
            (2, "rustc".to_string()),
            (4, "zsh".to_string()),
            (5, "zsh".to_string()),
        ]);
        let previous = snapshot(10, &[(1, 5, 300), (2, 0, 10), (4, 1, 5), (5, 1, 5)]);
        let current = snapshot(12, &[(1, 5, 400), (2, 3, 100), (4, 1, 5)]);

        let report = report(&owners, &names, &previous, &current);

        let process = |pid, name: &str, source, cpu_percent, megabytes| ProcessResources {
            pid,
            name: name.to_string(),
            source,
            cpu_percent,
            memory_bytes: megabytes * MEGABYTE,
        };
        assert_eq!(
            report,
            ProcessReport::from([
                (
                    7,
                    vec![
                        process(1, "claude", ResourceSource::Agent, 0.0, 400),
                        process(2, "rustc", ResourceSource::AgentChild, 150.0, 100),
                    ]
                ),
                (9, vec![process(4, "zsh", ResourceSource::Terminal, 0.0, 5)]),
            ])
        );
    }
}
