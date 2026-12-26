//! The sidebar's changes to one conversation: rename, label, unarchive. The
//! user's routes and the agents' workspace tools both go through here, so they
//! have the same effects and tell the same clients.
//!
//! Each one announces the conversation on the global feature channel as well as
//! to the clients that have it open: an agent changes conversations nobody has
//! open, and only the global channel refreshes the sidebar for those.

use super::models::FeatureStatus;
use super::service;
use super::title::lock_title_updates;
use crate::error::AppError;
use crate::feature_events::FeatureEventAction;
use crate::state::ProjectsContext;

/// Set the title, the label or both, announced once. `None` keeps a value; a
/// label of `Some(None)`, or a blank one, clears it.
///
/// This title was chosen by hand: one being generated no longer overwrites it.
pub async fn update(
    state: &ProjectsContext,
    id: i64,
    title: Option<&str>,
    label: Option<Option<&str>>,
) -> Result<(), AppError> {
    if let Some(title) = title {
        let _title_update = lock_title_updates(id).await;
        service::update_title_manually(&state.write_pool, id, title).await?;
        state.host.title_changed(id, title).await;
    }
    if let Some(label) = label {
        service::update_label(&state.write_pool, id, normalized_label(label)).await?;
        state.host.label_changed(id).await;
    }
    announce(state, id);
    Ok(())
}

/// A label as it is stored: trimmed, `None` when nothing is left of it.
pub fn normalized_label(label: Option<&str>) -> Option<&str> {
    label.map(str::trim).filter(|label| !label.is_empty())
}

/// Bring a conversation back from the archive. Its schedules stay paused.
pub async fn unarchive(state: &ProjectsContext, id: i64) -> Result<(), AppError> {
    // Hold the cleanup slot until the active status is persisted. A timed-out
    // destructive step must leave the conversation archived and its plan intact.
    let _cleanup_guard = super::archive_cleanup::runner::abandon(state, id).await?;
    service::update_status(&state.write_pool, id, FeatureStatus::Active, &*state.host).await?;
    announce(state, id);
    Ok(())
}

fn announce(state: &ProjectsContext, id: i64) {
    state
        .feature_events_tx
        .emit(id, None, FeatureEventAction::Updated);
}

#[cfg(test)]
mod tests {
    use super::normalized_label;

    #[test]
    fn a_blank_label_is_no_label() {
        assert_eq!(normalized_label(Some("  In review ")), Some("In review"));
        assert_eq!(normalized_label(Some("  ")), None);
        assert_eq!(normalized_label(None), None);
    }
}
