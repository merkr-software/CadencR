//! Named ways to drop a `Result` on purpose.
//!
//! The crate denies `clippy::let_underscore_must_use` (see `lib.rs`), so a bare
//! `let _ = fallible();` does not compile. An intentional discard goes through
//! one of these helpers instead, which states why nobody needs the error, or
//! carries a `#[expect(..., reason = "...")]` when no helper fits.

use std::fmt::Display;
use std::panic::Location;

pub use cadencr_agent_api::discard::{IgnoreClosed, KeepFirst, SendIgnoreClosed};

/// A WebSocket write fails once the peer's connection is gone; the socket's
/// read loop observes the same loss and ends the session.
pub trait IgnoreSocketClosed {
    fn ignore_closed(self);
}

impl IgnoreSocketClosed for Result<(), axum::Error> {
    fn ignore_closed(self) {}
}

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

/// A notice for the process's stderr when `tracing` cannot carry it: a failure
/// of the log itself. `eprintln!` would panic on a closed stderr (`EPIPE`);
/// here a stderr nobody reads any more just drops the notice, since nothing
/// else is left to tell.
pub fn stderr_notice(notice: impl Display) {
    use std::io::Write as _;
    drop(writeln!(std::io::stderr(), "{notice}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_accepts_failures() {
        cleanup(Err::<(), _>("already gone"), "test step");
        cleanup(Ok::<_, String>(()), "test step");
    }
}
