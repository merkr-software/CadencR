//! Opening a proposal from the app.
//!
//! - [`plan`]: what the form opens with, from this machine alone.
//! - [`routes`]: the form's requests, and what only the forge can say.
//! - [`submit`]: opens the proposal, never twice for one branch.
//! - [`digest`]: the changes, cut down for a model that describes them. The
//!   git domain knows no model: whoever writes the text asks for it here.
//!
//! What each forge is told lives with its adapter (`github/create.rs`, …).

pub(super) mod branch;
mod digest;
mod model;
mod plan;
pub mod routes;
mod submit;
mod template;
mod text;

use crate::error::AppError;
use crate::shared::singleflight::Singleflight;

/// Creations under way, by repository and branch.
pub type PrCreationFlights = Singleflight<String, Result<PrCreateResponse, AppError>>;

pub use digest::{change_digest, ChangeDigest};
pub use model::*;
pub(crate) use submit::{creation_error, proposal_forge};
pub use text::{clip_title, BranchCommit};

#[cfg(test)]
pub(crate) mod test_support;
