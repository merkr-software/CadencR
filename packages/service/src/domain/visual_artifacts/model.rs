//! Wire shape of a stored visual version.

use serde::Serialize;

/// One version of a visual, as stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct VisualVersionDto {
    pub visual_id: i64,
    pub version: i64,
    pub title: String,
    /// The HTML fragment the visual frame renders.
    pub html: String,
    /// When the version was saved, `YYYY-MM-DD HH:MM:SS` UTC.
    pub created_at: String,
}
