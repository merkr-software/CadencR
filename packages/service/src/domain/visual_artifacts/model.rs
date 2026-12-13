//! Wire and edit shapes of a stored visual version.

use serde::{Deserialize, Serialize};

/// One replacement. `old_text` must occur exactly once in the document as the
/// edits before it left it; an empty `new_text` deletes it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct VisualEdit {
    pub old_text: String,
    pub new_text: String,
}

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
