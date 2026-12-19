//! Telling clients that schedules changed.

use super::models::ScheduleRanEvent;
use crate::app_state::AppState;
use crate::shared::discard::IgnoreClosed;

/// Cue every open Schedules page and composer banner to refetch: without it, a
/// change made elsewhere (an agent, an archive, another device) stays invisible
/// until the user reloads. Send it once the change is committed, so a refetch
/// can't read back the old rows.
pub fn announce_changed(state: &AppState, schedule_ids: &[i64]) {
    for schedule_id in schedule_ids {
        state
            .schedule_events_tx
            .send(ScheduleRanEvent {
                schedule_id: *schedule_id,
            })
            .ignore_closed();
    }
}
