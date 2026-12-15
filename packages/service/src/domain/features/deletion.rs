//! What outlives a deleted conversation's rows.

use crate::app_state::AppState;
use crate::domain::feature_events::FeatureEventAction;
use crate::error::AppError;

/// What outlives a deleted conversation's rows: its runtime, its custom tabs'
/// backends, its statuses, and the clients' lists, told it is gone.
pub(super) async fn forget_deleted_feature(state: &AppState, id: i64) -> Result<(), AppError> {
    let runtime_cleanup = state.session_runtimes.retire_feature(id).await;
    state.persistence_health.forget_feature(id).await;
    // Its custom tabs' backends stop now, not when their leases lapse.
    state.plugin_tab_presence.release_features(&[id]);
    state
        .session_status_tx
        .forget_deleted_sessions(&state.write_pool)
        .await?;
    state
        .feature_events_tx
        .emit(id, None, FeatureEventAction::Deleted);
    runtime_cleanup.map_err(|error| {
        AppError::internal(format!(
            "Feature was deleted, but runtime cleanup failed: {error}"
        ))
    })
}
