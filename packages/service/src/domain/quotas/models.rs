use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::agents::adapter::{QuotaSnapshot, QuotaUnavailable};

/// What is known of one account's limits. `snapshot` and `unavailable` are
/// never both set. A failed read keeps the last snapshot beside its `error`.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct AccountQuota {
    pub provider: String,
    pub profile: Option<String>,
    pub snapshot: Option<QuotaSnapshot>,
    /// Why there is nothing to show. Not the same as nothing used.
    pub unavailable: Option<QuotaUnavailable>,
    /// Unix seconds of the last figures received.
    pub read_at: Option<i64>,
    /// Why the latest read failed.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct RefreshQuotaRequest {
    pub provider: String,
    #[serde(default)]
    pub profile: Option<String>,
}

/// A conversation a spent limit stopped, waiting for the user's decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
pub struct QuotaPause {
    pub feature_id: i64,
    pub provider: String,
    pub profile: Option<String>,
    /// Unix seconds.
    pub resets_at: i64,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct ScheduleQuotaResumeRequest {
    /// What the agent receives at the reset, in the user's language.
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct QuotaPauseDismissed {
    pub dismissed: bool,
}

/// Limits or a pause changed; clients read again what they show of it.
#[derive(Debug, Clone, Default, Serialize)]
pub struct QuotaChangedEvent {
    /// The provider whose limits changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// The conversation whose pause changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_id: Option<i64>,
}
