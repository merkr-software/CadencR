use std::io;
use std::mem::{size_of, MaybeUninit};
use std::sync::OnceLock;
use std::time::Duration;

use super::{ProcessUsage, UsageSnapshot};

pub(super) fn usage(pids: &[i32]) -> io::Result<UsageSnapshot> {
    let ticks = MachTicks::get()?;
    let processes = pids
        .iter()
        .filter_map(|&pid| {
            let info = resource_usage(pid)?;
            let usage = ProcessUsage {
                started: ticks.duration(info.ri_proc_start_abstime),
                cpu: ticks.duration(info.ri_user_time.saturating_add(info.ri_system_time)),
                memory_bytes: info.ri_phys_footprint,
            };
            Some((pid, usage))
        })
        .collect();
    Ok(UsageSnapshot {
        // The clock process start times are on: it stops while the machine sleeps.
        at: super::clock(libc::CLOCK_UPTIME_RAW)?,
        processes,
    })
}

/// `None` when the process is gone or belongs to another user.
fn resource_usage(pid: i32) -> Option<libc::rusage_info_v2> {
    let mut info = MaybeUninit::<libc::rusage_info_v2>::zeroed();
    // SAFETY: the buffer is the struct the V2 flavor fills.
    let result = unsafe {
        libc::proc_pid_rusage(
            pid,
            libc::RUSAGE_INFO_V2,
            info.as_mut_ptr().cast::<libc::rusage_info_t>(),
        )
    };
    // SAFETY: the call succeeded, and the struct is plain integers anyway.
    (result == 0).then(|| unsafe { info.assume_init() })
}

/// The kernel counts process times in Mach ticks, which are nanoseconds on
/// Intel only.
#[derive(Clone, Copy)]
struct MachTicks {
    numerator: u32,
    denominator: u32,
}

impl MachTicks {
    fn get() -> io::Result<Self> {
        static TICKS: OnceLock<Option<MachTicks>> = OnceLock::new();
        TICKS
            .get_or_init(Self::read)
            .ok_or_else(|| io::Error::other("the kernel did not give its clock's timebase"))
    }

    #[expect(
        deprecated,
        reason = "libc points at the mach2 crate, one more dependency for this single call"
    )]
    fn read() -> Option<Self> {
        let mut info = libc::mach_timebase_info { numer: 0, denom: 0 };
        // SAFETY: the call fills the struct it is given.
        let result = unsafe { libc::mach_timebase_info(&mut info) };
        (result == 0 && info.denom != 0).then_some(Self {
            numerator: info.numer,
            denominator: info.denom,
        })
    }

    fn duration(self, ticks: u64) -> Duration {
        let nanos = u128::from(ticks) * u128::from(self.numerator) / u128::from(self.denominator);
        Duration::from_nanos(u64::try_from(nanos).unwrap_or(u64::MAX))
    }
}

/// The command line of `pid`, empty when it cannot be read.
pub(super) fn arguments(pid: i32) -> Vec<String> {
    process_arguments(pid)
        .and_then(|buffer| parse_arguments(&buffer))
        .unwrap_or_default()
}

/// `KERN_PROCARGS2`: the argument count, the executable's path, padding, then
/// the arguments and the environment, each ended by a NUL.
fn process_arguments(pid: i32) -> Option<Vec<u8>> {
    let mut query = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut read = |buffer: *mut libc::c_void, size: &mut usize| {
        // SAFETY: `size` is the length of `buffer`, or `buffer` is null and
        // the call only answers the length it needs.
        unsafe { libc::sysctl(query.as_mut_ptr(), 3, buffer, size, std::ptr::null_mut(), 0) }
    };
    let mut needed = 0;
    if read(std::ptr::null_mut(), &mut needed) != 0 || needed == 0 {
        return None;
    }
    let mut buffer = vec![0_u8; needed];
    let mut size = needed;
    if read(buffer.as_mut_ptr().cast(), &mut size) != 0 {
        return None;
    }
    buffer.truncate(size);
    // A buffer too short gets the end of the block, where arguments cannot be
    // told apart: the process may have run another program in between.
    let mut after = 0;
    (read(std::ptr::null_mut(), &mut after) == 0 && after == needed).then_some(buffer)
}

fn parse_arguments(buffer: &[u8]) -> Option<Vec<String>> {
    let (count, rest) = buffer.split_at_checked(size_of::<libc::c_int>())?;
    let count = usize::try_from(libc::c_int::from_ne_bytes(count.try_into().ok()?)).ok()?;
    let path_end = rest.iter().position(|byte| *byte == 0)?;
    let padded = &rest[path_end..];
    let start = padded.iter().position(|byte| *byte != 0)?;
    Some(
        padded[start..]
            .split(|byte| *byte == 0)
            .take(count)
            .map(|argument| String::from_utf8_lossy(argument).into_owned())
            .collect(),
    )
}

/// The executable's file name, the first 32 bytes of it.
pub(super) fn program_name(pid: i32) -> Option<String> {
    let mut buffer = [0_u8; 64];
    let size = u32::try_from(buffer.len()).ok()?;
    // SAFETY: the buffer holds `size` writable bytes.
    let written = unsafe { libc::proc_name(pid, buffer.as_mut_ptr().cast(), size) };
    let written = usize::try_from(written).ok().filter(|count| *count > 0)?;
    Some(String::from_utf8_lossy(&buffer[..written.min(buffer.len())]).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_stop_before_the_environment() {
        let mut buffer = 2_i32.to_ne_bytes().to_vec();
        buffer.extend_from_slice(b"/bin/node\0\0\0\0node\0a.js\0TOKEN=secret\0");
        assert_eq!(
            parse_arguments(&buffer),
            Some(vec!["node".to_string(), "a.js".to_string()])
        );
        assert_eq!(parse_arguments(b"\0"), None);
    }
}
