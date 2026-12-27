use std::io;
use std::time::Duration;

use super::{ProcessUsage, UsageSnapshot};
use crate::process_table::stat_fields;

pub(super) fn usage(pids: &[i32]) -> io::Result<UsageSnapshot> {
    let ticks_per_second = ticks_per_second()?;
    let processes = pids
        .iter()
        .filter_map(|&pid| {
            // Unreadable once the process has exited: omitted.
            let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
            let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
            let (cpu, started) = stat_times(&stat, ticks_per_second)?;
            let usage = ProcessUsage {
                started,
                cpu,
                memory_bytes: private_memory(&status),
            };
            Some((pid, usage))
        })
        .collect();
    Ok(UsageSnapshot {
        // The clock process start times are on: since boot, suspend included.
        at: super::clock(libc::CLOCK_BOOTTIME)?,
        processes,
    })
}

fn ticks_per_second() -> io::Result<u64> {
    // SAFETY: sysconf only reads a system constant.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    u64::try_from(ticks)
        .ok()
        .filter(|ticks| *ticks > 0)
        .ok_or_else(|| io::Error::other("the system did not give its clock tick rate"))
}

/// CPU time (fields 14 and 15, user and system) and start (field 22). `None`
/// for a zombie: it has exited, only its parent has not noticed yet. A leader
/// whose other threads (field 20) still run looks like one, and is not.
fn stat_times(stat: &[u8], ticks_per_second: u64) -> Option<(Duration, Duration)> {
    let mut fields = stat_fields(stat)?;
    let state = fields.next()?;
    let mut number = |skipped: usize| fields.nth(skipped)?.parse::<u64>().ok();
    let user = number(14 - 4)?;
    let system = number(0)?;
    let threads = number(20 - 16)?;
    let started = number(22 - 21)?;
    if state == "Z" && threads <= 1 {
        return None;
    }
    let duration = |ticks: u64| Duration::from_secs_f64(ticks as f64 / ticks_per_second as f64);
    Some((duration(user + system), duration(started)))
}

/// Anonymous pages, in memory or swapped out: resident memory also counts the
/// file pages every process of a program shares.
fn private_memory(status: &str) -> u64 {
    status
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            if !matches!(key, "RssAnon" | "VmSwap") {
                return None;
            }
            value.trim().strip_suffix("kB")?.trim().parse::<u64>().ok()
        })
        .map(|kilobytes| kilobytes * 1024)
        .sum()
}

/// The command line of `pid`, empty when it cannot be read.
pub(super) fn arguments(pid: i32) -> Vec<String> {
    let Ok(line) = std::fs::read(format!("/proc/{pid}/cmdline")) else {
        return Vec::new();
    };
    line.strip_suffix(b"\0")
        .unwrap_or(&line)
        .split(|byte| *byte == 0)
        .map(|argument| String::from_utf8_lossy(argument).into_owned())
        .collect()
}

/// The kernel's own name for the process, its first 15 bytes.
pub(super) fn program_name(pid: i32) -> Option<String> {
    let name = std::fs::read(format!("/proc/{pid}/comm")).ok()?;
    let name = String::from_utf8_lossy(&name).trim().to_string();
    (!name.is_empty()).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_past_a_command_name_with_spaces() {
        let stat = b"4242 (my (odd) cmd) S 1 4242 4242 0 -1 4194560 120 0 0 0 150 50 0 0 \
                    20 0 1 0 98700 1000 10";
        assert_eq!(
            stat_times(stat, 100),
            Some((Duration::from_secs(2), Duration::from_secs(987)))
        );
        assert_eq!(stat_times(b"garbage", 100), None);
        let zombie = String::from_utf8_lossy(stat).replace(") S ", ") Z ");
        assert_eq!(stat_times(zombie.as_bytes(), 100), None);
        let threads_left = zombie.replace(" 20 0 1 0 ", " 20 0 3 0 ");
        assert!(stat_times(threads_left.as_bytes(), 100).is_some());
    }

    #[test]
    fn memory_counts_private_pages_only() {
        let status = "Name:\tnode\nVmRSS:\t  9000 kB\nRssAnon:\t  2000 kB\n\
                      RssFile:\t  7000 kB\nVmSwap:\t    24 kB\n";
        assert_eq!(private_memory(status), 2024 * 1024);
    }
}
