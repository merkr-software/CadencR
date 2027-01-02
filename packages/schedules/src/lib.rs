//! Work started later, without the user in front: schedules, which send a
//! prompt, run a custom action or open a conversation (here or on another
//! machine) when their time comes; and the usage limits of provider accounts,
//! whose spent ones pause a conversation until a schedule resumes it at the
//! reset; and the pull requests an agent looks after until they can be merged.

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

// Unit tests link the provider table the service ships.
#[cfg(test)]
#[path = "../../service/src/assembly/mod.rs"]
mod assembly;

pub mod pr_autopilot;
pub mod quotas;
pub mod schedules;
pub mod state;
