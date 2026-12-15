//! What the queue's statements share.

use crate::domain::mesh::revocations::node_not_revoked_sql;
use crate::error::AppError;

/// The current time, in SQL, as the queue stamps it.
pub(in crate::domain::mesh::launch_queue) const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')";

pub(super) fn to_json<T: serde::Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value).map_err(|error| AppError::internal(error.to_string()))
}

/// Whether the launch's machine was unpaired (its revocation is stored).
pub(super) fn unpaired() -> String {
    format!("NOT {}", node_not_revoked_sql("target_node_id"))
}

/// The error of a launch whose machine was unpaired, as `(code, message)`
/// SQL expressions: one never sent cannot exist there, one sent may.
pub(super) fn unpaired_error() -> (&'static str, &'static str) {
    (
        "CASE WHEN sent_at IS NULL THEN 'MESH_NODE_UNPAIRED' ELSE 'MESH_NODE_UNPAIRED_SENT' END",
        "CASE WHEN sent_at IS NULL
            THEN 'This machine was unpaired: the launch can no longer reach it'
            ELSE 'This machine was unpaired after the launch was sent to it: its conversation \
                  may exist there, out of reach from here' END",
    )
}

/// The assignments that put a launch back to waiting until `next` (an SQL
/// expression), unless its machine was unpaired meanwhile: then it fails
/// for good with [`unpaired_error`], instead of waiting for a machine it
/// can no longer reach.
pub(super) fn wait_unless_unpaired(next: &str) -> String {
    fail_if(
        &unpaired(),
        [
            "'waiting'",
            next,
            "last_error_code",
            "last_error",
            "last_error_details",
        ],
    )
}

/// The assignments of `state`, `next_attempt_at`, `last_error_code`,
/// `last_error` and `last_error_details`: `otherwise`, or the unpaired
/// failure ([`unpaired_error`]) when `unpaired` (an SQL condition) holds.
pub(super) fn fail_if(unpaired: &str, otherwise: [&str; 5]) -> String {
    let (code, message) = unpaired_error();
    let [state, next, error_code, error, details] = otherwise;
    format!(
        "state = CASE WHEN {unpaired} THEN 'failed' ELSE {state} END,
         next_attempt_at = CASE WHEN {unpaired} THEN NULL ELSE {next} END,
         last_error_code = CASE WHEN {unpaired} THEN {code} ELSE {error_code} END,
         last_error = CASE WHEN {unpaired} THEN {message} ELSE {error} END,
         last_error_details = CASE WHEN {unpaired} THEN NULL ELSE {details} END"
    )
}
