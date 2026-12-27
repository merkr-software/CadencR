//! OS process observation and process group teardown shared by runtime clients and the host.

#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use std::fmt::Display;
use std::panic::Location;

pub mod process_group;
pub mod process_table;
pub mod process_usage;

#[cfg(feature = "test-support")]
pub mod test_env;
#[cfg(all(unix, any(test, feature = "test-support")))]
pub mod test_processes;
#[cfg(feature = "test-support")]
pub mod test_tracing;

/// Cleanup whose failure leaves nothing for anyone to act on: killing a child
/// that may already have exited, removing a temporary file, waiting for a task
/// that is being torn down. The failure is still logged at debug level with
/// the caller's location, for diagnosis. Only the outer error is logged: for
/// `timeout(.., fut)` that is the deadline, not `fut`'s own result.
#[track_caller]
pub fn cleanup<T, E: Display>(result: Result<T, E>, what: &str) {
    if let Err(error) = result {
        let caller = Location::caller();
        tracing::debug!(
            caller = %format_args!("{}:{}", caller.file(), caller.line()),
            "cleanup step failed ({what}): {error}"
        );
    }
}
