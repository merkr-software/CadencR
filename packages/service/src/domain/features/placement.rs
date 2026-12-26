//! The placement a task was started with, kept on its conversation (feature
//! setting `placement`) so the machine it runs on still says why.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::error::AppError;

/// Holds a [`PlacementSummary`] as JSON.
pub use crate::domain::settings_allowlist::PLACEMENT_SETTING_KEY;

/// Why a machine ranks where it does. Codes, never prose.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum ReasonCode {
    /// The project's preferred machine.
    Pinned,
    /// The project has a preferred machine that cannot take the task (or is
    /// not known): this machine ranks without it.
    PinUnavailable,
    /// The machine already has the project.
    HasProject,
    /// The machine will clone the project before it starts.
    WillClone,
    /// The machine the user is on.
    RequestingMachine,
    /// A caveat, not a rank factor: the provider's sign-in cannot be known
    /// before a turn, so the first turn may ask the user to sign in.
    ProviderAuthUnknown,
    /// Outranks the next eligible machine because it is less loaded.
    LessLoaded,
    /// Outranks the next eligible machine because it runs on AC power and
    /// that one on battery.
    OnAcPower,
    /// Ties the next eligible machine on every other rule; ahead by name
    /// (then node id, for equal names).
    NameOrder,
}

/// The machine "Auto" chose for a conversation, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacementSummary {
    pub node_id: String,
    /// The machine's name when it was chosen.
    pub name: String,
    pub reasons: Vec<ReasonCode>,
    /// When it was chosen (RFC 3339, UTC).
    pub decided_at: String,
}

/// The stored form of a `placement` value: a valid summary, re-serialized.
/// Anything else is refused rather than kept as a string no client can read.
pub fn normalize_summary(value: &str) -> Result<String, AppError> {
    let summary: PlacementSummary = serde_json::from_str(value)
        .map_err(|error| AppError::BadRequest(format!("invalid placement: {error}")))?;
    if summary.node_id.trim().is_empty() {
        return Err(AppError::BadRequest(
            "invalid placement: empty node_id".into(),
        ));
    }
    serde_json::to_string(&summary).map_err(|error| AppError::internal(error.to_string()))
}

/// Keep why `feature_id` runs where it does, as its `placement` setting.
pub async fn keep_summary(
    pool: &sqlx::SqlitePool,
    feature_id: i64,
    summary: &PlacementSummary,
) -> Result<(), AppError> {
    let value = serde_json::to_string(summary).map_err(|e| AppError::internal(e.to_string()))?;
    crate::domain::features::service::set_feature_setting(
        pool,
        feature_id,
        PLACEMENT_SETTING_KEY,
        &normalize_summary(&value)?,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_summary_is_stored() {
        let stored = normalize_summary(
            r#"{"node_id":"n1","name":"devbox","reasons":["has_project","less_loaded"],"decided_at":"2026-12-11T10:00:00Z","extra":1}"#,
        )
        .unwrap();
        let back: PlacementSummary = serde_json::from_str(&stored).unwrap();
        assert_eq!(
            back.reasons,
            vec![ReasonCode::HasProject, ReasonCode::LessLoaded]
        );
        assert!(!stored.contains("extra"));
        for bad in [
            "",
            "devbox",
            r#"{"node_id":"","name":"x","reasons":[],"decided_at":"t"}"#,
            r#"{"node_id":"n","name":"x","reasons":["fastest"],"decided_at":"t"}"#,
        ] {
            assert!(normalize_summary(bad).is_err(), "{bad:?}");
        }
    }
}
