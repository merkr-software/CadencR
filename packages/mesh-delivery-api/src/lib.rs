//! One claimed launch. The host keeps the row, lease and peer request opaque.
//! The queue's public outcome and error are also used by schedule reconciliation.

use std::future::Future;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Why a launch failed, or why its last attempt did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct LaunchError {
    /// Stable code (`MESH_PEER_CLONE_FAILED`, `MESH_PEER_REFUSED`, …).
    pub code: String,
    pub message: String,
    /// The error's public details: the peer's `status`/`code`, a
    /// `clone_error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

/// How a delivery ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Delivery {
    /// Not waiting (another delivery took it, or it settled), or this
    /// delivery's lease ran out: what it learnt is left to the next one.
    NotClaimed,
    Delivered {
        conversation_uuid: Option<String>,
        /// The conversation exists there but its first prompt did not start.
        warning: Option<LaunchError>,
    },
    /// It waits again: the machine could not take it now.
    Retrying(LaunchError),
    Failed(LaunchError),
    /// Cancelled while it was being prepared: nothing was sent.
    Cancelled,
}

/// When a launch whose attempt failed is tried again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Retry {
    /// RFC 3339.
    pub at: String,
    /// The attempt counts in `attempts` (and the backoff after it). A
    /// machine still syncing after its restart never took the launch up.
    pub counted: bool,
}

/// Only the part of a spawn response the queue records.
pub struct Receipt {
    pub session_uuid: String,
    pub conversation_uuid: Option<String>,
    pub warning: Option<LaunchError>,
    pub outcome_pending: bool,
}

/// Previous failure metadata for this delivery's backoff.
pub struct History<'a> {
    pub attempts: i64,
    pub last_error_code: Option<&'a str>,
    pub last_error_details: Option<&'a str>,
}

/// Operations bound to a single launch and lease. Attempt errors are recorded
/// on the launch, including a failed send marker. Errors reading cancellation
/// or recording the result go back to the owner to release the lease.
pub trait Attempt: Sync {
    type Request: Send;
    type Error: Send;

    fn history(&self) -> History<'_>;
    fn upgrade_required(&self) -> LaunchError;
    /// Only an explicit unknown key authorizes preparation.
    fn lookup(&self) -> impl Future<Output = Result<Option<Receipt>, LaunchError>> + Send;
    /// Resolve or clone the origin and restore the request, including attachments.
    fn prepare(&self) -> impl Future<Output = Result<Self::Request, LaunchError>> + Send;
    fn mark_sent(&self) -> impl Future<Output = Result<bool, LaunchError>> + Send;
    fn spawn(
        &self,
        request: Self::Request,
    ) -> impl Future<Output = Result<Receipt, LaunchError>> + Send;

    /// A conditional write returns false if this attempt no longer owns the row.
    fn delivered(
        &self,
        receipt: &Receipt,
    ) -> impl Future<Output = Result<bool, Self::Error>> + Send;
    fn failed(
        &self,
        error: &LaunchError,
        retry: Option<&Retry>,
    ) -> impl Future<Output = Result<bool, Self::Error>> + Send;
    fn cancelled(&self) -> impl Future<Output = Result<bool, Self::Error>> + Send;
}
