//! What the queue's statements share.

use crate::error::AppError;

/// The current time, in SQL, as the queue stamps it.
pub(in crate::domain::mesh::launch_queue) const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')";

pub(super) fn to_json<T: serde::Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value).map_err(|error| AppError::internal(error.to_string()))
}
