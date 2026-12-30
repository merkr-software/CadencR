//! What a process costs: its CPU time and its memory, read from the kernel.
//!
//! The figures are the ones each platform's own monitor shows. Memory is what
//! would come back if the process stopped, so summing a process tree does not
//! count shared pages several times: the physical footprint on macOS
//! (Activity Monitor's "Memory"), anonymous plus swapped pages on Linux.

use std::collections::HashMap;
use std::io;
use std::time::Duration;

mod name;

#[cfg(target_os = "macos")]
#[path = "process_usage/macos.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "process_usage/linux.rs"]
mod platform;

/// The resources of one process at one instant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessUsage {
    /// When the process started, on the clock of [`UsageSnapshot::at`]: a pid
    /// with another start is another process.
    pub started: Duration,
    /// CPU time spent since then, all threads together.
    pub cpu: Duration,
    pub memory_bytes: u64,
}

/// The resources of several processes, read together.
#[derive(Debug, Clone, Default)]
pub struct UsageSnapshot {
    /// When they were read, on the system's own monotonic clock (since boot).
    pub at: Duration,
    pub processes: HashMap<i32, ProcessUsage>,
}

impl UsageSnapshot {
    /// The CPU `pid` used between `previous` and this snapshot, where 1.0 is
    /// one core fully used. A process that `previous` does not hold is
    /// measured from its start, or over the same window when it started within
    /// it, so a compiler that lives for a second still counts. 0 for a pid
    /// this snapshot does not hold.
    pub fn cpu_since(&self, previous: &UsageSnapshot, pid: i32) -> f64 {
        let Some(current) = self.processes.get(&pid) else {
            return 0.0;
        };
        let window = self.at.saturating_sub(previous.at);
        let (spent, over) = match previous.processes.get(&pid) {
            Some(earlier) if earlier.started == current.started => {
                (current.cpu.saturating_sub(earlier.cpu), window)
            }
            _ => (
                current.cpu,
                window.max(self.at.saturating_sub(current.started)),
            ),
        };
        if over.is_zero() {
            return 0.0;
        }
        spent.as_secs_f64() / over.as_secs_f64()
    }
}

/// Resources of each requested pid. A process that exited, or one this user
/// may not inspect, is omitted. Returns `ErrorKind::Unsupported` on a platform
/// without a process table to read.
pub async fn usage(pids: &[i32]) -> io::Result<UsageSnapshot> {
    let pids = pids.to_vec();
    tokio::task::spawn_blocking(move || platform::usage(&pids))
        .await
        .map_err(io::Error::other)?
}

/// A short name for each requested pid: its program, with the script an
/// interpreter runs (`node vite.js`). Never the rest of the command line,
/// which can hold a secret. A process that exited is omitted.
pub async fn names(pids: &[i32]) -> io::Result<HashMap<i32, String>> {
    let pids = pids.to_vec();
    tokio::task::spawn_blocking(move || {
        pids.into_iter()
            .filter_map(|pid| {
                let name = name::display_name(&platform::arguments(pid))
                    .or_else(|| platform::program_name(pid))?;
                Some((pid, name))
            })
            .collect()
    })
    .await
    .map_err(io::Error::other)
}

/// The time on one of the system's clocks.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn clock(id: libc::clockid_t) -> io::Result<Duration> {
    let mut time = std::mem::MaybeUninit::<libc::timespec>::zeroed();
    // SAFETY: clock_gettime fills the timespec it is given.
    let time = unsafe {
        if libc::clock_gettime(id, time.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error());
        }
        time.assume_init()
    };
    Ok(Duration::new(
        u64::try_from(time.tv_sec).map_err(io::Error::other)?,
        u32::try_from(time.tv_nsec).map_err(io::Error::other)?,
    ))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod platform {
    use std::io;

    use super::UsageSnapshot;

    pub(super) fn usage(_pids: &[i32]) -> io::Result<UsageSnapshot> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "reading process resources is not supported on this platform",
        ))
    }

    pub(super) fn arguments(_pid: i32) -> Vec<String> {
        Vec::new()
    }

    pub(super) fn program_name(_pid: i32) -> Option<String> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(at_ms: u64, processes: &[(i32, u64, u64)]) -> UsageSnapshot {
        UsageSnapshot {
            at: Duration::from_millis(at_ms),
            processes: processes
                .iter()
                .map(|&(pid, started_ms, cpu_ms)| {
                    let usage = ProcessUsage {
                        started: Duration::from_millis(started_ms),
                        cpu: Duration::from_millis(cpu_ms),
                        memory_bytes: 0,
                    };
                    (pid, usage)
                })
                .collect(),
        }
    }

    #[test]
    fn cpu_is_what_was_spent_between_the_two_readings() {
        let before = snapshot(10_000, &[(1, 0, 5_000)]);
        let after = snapshot(12_000, &[(1, 0, 8_000)]);
        assert_eq!(after.cpu_since(&before, 1), 1.5);
        assert_eq!(after.cpu_since(&before, 2), 0.0);
    }

    #[test]
    fn a_process_born_between_two_readings_counts_over_the_whole_window() {
        let before = snapshot(10_000, &[]);
        let after = snapshot(12_000, &[(1, 11_500, 500)]);
        assert_eq!(after.cpu_since(&before, 1), 0.25);
    }

    #[test]
    fn an_old_process_seen_for_the_first_time_reads_as_its_average() {
        let before = snapshot(100_000, &[]);
        let after = snapshot(102_000, &[(1, 2_000, 10_000)]);
        assert_eq!(after.cpu_since(&before, 1), 0.1);
    }

    #[test]
    fn a_reused_pid_does_not_inherit_the_previous_process() {
        let before = snapshot(10_000, &[(1, 0, 9_000)]);
        let after = snapshot(12_000, &[(1, 11_000, 1_000)]);
        assert_eq!(after.cpu_since(&before, 1), 0.5);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn own_cpu() -> Duration {
        let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
        // SAFETY: getrusage fills the writable struct it is given.
        let usage = unsafe {
            assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
            usage.assume_init()
        };
        let duration = |time: libc::timeval| {
            Duration::from_secs(time.tv_sec as u64) + Duration::from_micros(time.tv_usec as u64)
        };
        duration(usage.ru_utime) + duration(usage.ru_stime)
    }

    /// Guards the unit the kernel answers in (macOS counts in Mach ticks, 41
    /// times coarser than nanoseconds on Apple silicon).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[tokio::test]
    async fn this_process_reads_as_getrusage_measures_it() {
        let pid = i32::try_from(std::process::id()).unwrap();
        let mut spin = 0_u64;
        while own_cpu() < Duration::from_millis(200) {
            spin = std::hint::black_box(spin.wrapping_add(1));
        }
        // Linux rounds each of user and system time down to a 10 ms tick.
        let before = own_cpu().saturating_sub(Duration::from_millis(20));

        let read = usage(&[pid]).await.unwrap();

        let after = own_cpu() + Duration::from_millis(20);
        let own = read.processes[&pid];
        assert!(own.cpu >= before && own.cpu <= after, "{own:?} {before:?}");
        assert!(own.started < read.at, "{own:?} {:?}", read.at);
        assert!(own.memory_bytes > 100_000, "{own:?}");
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[tokio::test]
    async fn a_process_that_exited_is_omitted() {
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let gone = i32::try_from(child.id()).unwrap();
        child.wait().unwrap();

        assert!(usage(&[gone]).await.unwrap().processes.is_empty());
        assert!(names(&[gone]).await.unwrap().is_empty());
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[tokio::test]
    async fn a_running_script_is_named_after_its_file_and_not_its_arguments() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("watch.sh");
        std::fs::write(&script, "echo ready\nread -r _\n").unwrap();
        let mut child = std::process::Command::new("/bin/sh")
            .arg(&script)
            .arg("--token=secret")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let pid = i32::try_from(child.id()).unwrap();
        // On Linux `spawn` returns during the exec, before the kernel shows the
        // arguments: wait for the script itself.
        let mut ready = [0; 6];
        std::io::Read::read_exact(child.stdout.as_mut().unwrap(), &mut ready).unwrap();

        let found = names(&[pid]).await.unwrap();
        child.kill().unwrap();
        child.wait().unwrap();

        assert_eq!(found.get(&pid).map(String::as_str), Some("sh watch.sh"));
    }
}
