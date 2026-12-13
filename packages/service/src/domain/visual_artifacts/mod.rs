//! Versioned HTML visuals. An agent draws one with the `project_visual_create`
//! MCP tool and changes it with `project_visual_edit` (old_text / new_text
//! replacements against a version), so a change request costs the changed
//! text, not the whole document again. The conversation shows each tool call
//! as the visual it produced, fetched from `GET
//! /api/visuals/{visual_id}/versions/{version}`.
//!
//! A visual belongs to the conversation (feature) that created it. Versions
//! are immutable and form a tree: an edit names its base version, which need
//! not be the latest (rewind and fork can edit an older one). The MCP control
//! endpoints live in `domain::mcp::control::visuals`.

mod edit;
mod limits;
mod model;
pub mod routes;
mod store;

use axum::http::StatusCode;

use crate::error::AppError;

pub(crate) use edit::{edit_visual, BaseVersion};
pub(crate) use limits::{
    check_edits, check_html, normalize_title, MAX_EDITS, MAX_HTML_BYTES, MAX_TITLE_CHARS,
};
pub(crate) use model::VisualEdit;
pub use model::VisualVersionDto;
#[cfg(test)]
pub(crate) use store::test_support;
pub(crate) use store::{add_version, create_visual, latest_version, version, visual_project};

const VISUAL_NOT_FOUND: &str = "VISUAL_NOT_FOUND";
const VISUAL_VERSION_NOT_FOUND: &str = "VISUAL_VERSION_NOT_FOUND";

/// The visual does not exist, or the caller may not see it.
pub(crate) fn visual_not_found(visual_id: i64) -> AppError {
    AppError::coded(
        StatusCode::NOT_FOUND,
        VISUAL_NOT_FOUND,
        format!("visual {visual_id} was not found in this project"),
    )
}

/// The visual exists but has no such version; `latest` names the one it has,
/// when known, so the agent can retry against it.
pub(crate) fn version_not_found(visual_id: i64, version: i64, latest: Option<i64>) -> AppError {
    let message = match latest {
        Some(latest) => {
            format!("visual {visual_id} has no version {version}; its latest version is {latest}")
        }
        None => format!("visual {visual_id} has no version {version}"),
    };
    AppError::coded(StatusCode::NOT_FOUND, VISUAL_VERSION_NOT_FOUND, message)
}
