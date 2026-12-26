use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::Deserialize;

use crate::domain::conversations::state::ConversationsContext;
use crate::error::AppError;

use super::models::{UsageStatsEntry, UsageStatsResponse};
use super::repository;

/// Trailing window shown by the settings Stats tab when the client asks for no
/// particular range.
const DEFAULT_DAYS: i64 = 30;
/// Upper bound on the window. Keeps a hand-crafted request from scanning the
/// whole table; two years is far beyond any useful bar-chart density.
const MAX_DAYS: i64 = 730;

#[derive(Debug, Deserialize)]
pub struct UsageStatsQuery {
    /// Size of the trailing window in days, counting today. Clamped to
    /// `1..=730`; defaults to 30.
    days: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/usage-stats",
    params(("days" = Option<i64>, Query, description = "Trailing window in days (1-730, default 30)")),
    responses((status = 200, body = UsageStatsResponse))
)]
pub async fn get_usage_stats_handler(
    State(state): State<ConversationsContext>,
    Query(query): Query<UsageStatsQuery>,
) -> Result<Json<UsageStatsResponse>, AppError> {
    let days = clamp_days(query.days);
    // One captured day anchors both ends of the window, so a request that
    // straddles UTC midnight cannot pair one day's axis with another day's rows.
    let stats = async {
        let end_day = repository::end_day(&state.read_pool).await?;
        let entries: Vec<UsageStatsEntry> =
            repository::list_window(&state.read_pool, &end_day, days).await?;
        Ok::<_, sqlx::Error>((end_day, entries))
    };
    let ((end_day, entries), recording_issue) =
        tokio::try_join!(stats, super::health::snapshot(&state.read_pool))?;
    Ok(Json(UsageStatsResponse {
        days,
        end_day,
        entries,
        recording_issue,
    }))
}

/// Retire the recording warning the stats read reports.
///
/// Acknowledge the current service run's recording failures. A later failure
/// raises the warning again.
#[utoipa::path(
    delete,
    path = "/api/usage-stats/recording-issue",
    responses((status = 204, description = "Warning dismissed"))
)]
pub async fn dismiss_usage_recording_issue_handler(
    State(state): State<ConversationsContext>,
) -> Result<StatusCode, AppError> {
    super::health::acknowledge(&state.write_pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn clamp_days(requested: Option<i64>) -> i64 {
    requested.unwrap_or(DEFAULT_DAYS).clamp(1, MAX_DAYS)
}

pub fn usage_stats_router() -> Router<ConversationsContext> {
    Router::new()
        .route("/api/usage-stats", get(get_usage_stats_handler))
        .route(
            "/api/usage-stats/recording-issue",
            delete(dismiss_usage_recording_issue_handler),
        )
}

#[cfg(test)]
mod tests {
    use super::{clamp_days, DEFAULT_DAYS, MAX_DAYS};

    #[test]
    fn defaults_to_a_thirty_day_window() {
        assert_eq!(clamp_days(None), DEFAULT_DAYS);
    }

    #[test]
    fn clamps_out_of_range_windows() {
        assert_eq!(clamp_days(Some(0)), 1);
        assert_eq!(clamp_days(Some(-5)), 1);
        assert_eq!(clamp_days(Some(100_000)), MAX_DAYS);
    }

    #[test]
    fn keeps_windows_inside_the_range() {
        assert_eq!(clamp_days(Some(7)), 7);
        assert_eq!(clamp_days(Some(MAX_DAYS)), MAX_DAYS);
    }
}
