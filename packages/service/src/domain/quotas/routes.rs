use std::time::Duration;

use axum::extract::{Json, Path, Query, State};
use axum::routing::{get, post};
use axum::Router;
use serde::Deserialize;

use super::models::{
    AccountQuota, QuotaPause, QuotaPauseDismissed, RefreshQuotaRequest, ScheduleQuotaResumeRequest,
};
use super::{pauses, QuotaAccount};
use crate::domain::schedules::models::Schedule;
use crate::domain::schedules::service::announce_changed;
use crate::domain::schedules::state::{SchedulesContext, SchedulesState};
use crate::error::AppError;

/// Limits move slowly between turns, which refresh them themselves.
const VIEW_AGE: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct AccountQuotaParams {
    pub provider: String,
    /// The provider's selected profile when omitted.
    pub profile: Option<String>,
}

/// The usage limits of one provider account. May start the provider's CLI,
/// without sending a prompt.
#[utoipa::path(
    get,
    path = "/api/quotas",
    params(AccountQuotaParams),
    responses((status = 200, body = AccountQuota))
)]
pub async fn get_account_quota_handler(
    State(state): State<SchedulesState>,
    Query(params): Query<AccountQuotaParams>,
) -> Result<Json<AccountQuota>, AppError> {
    let (account, adapter) = QuotaAccount::resolve(&params.provider, params.profile.as_deref())?;
    Ok(Json(state.quotas.read(adapter, &account, VIEW_AGE).await))
}

/// Read an account's limits now, whatever the age of the last reading.
#[utoipa::path(
    post,
    path = "/api/quotas/refresh",
    request_body = RefreshQuotaRequest,
    responses((status = 200, body = AccountQuota))
)]
pub async fn refresh_account_quota_handler(
    State(state): State<SchedulesState>,
    Json(body): Json<RefreshQuotaRequest>,
) -> Result<Json<AccountQuota>, AppError> {
    let (account, adapter) = QuotaAccount::resolve(&body.provider, body.profile.as_deref())?;
    Ok(Json(
        state.quotas.read(adapter, &account, Duration::ZERO).await,
    ))
}

/// The resume offered to a conversation a spent limit stopped, if any.
#[utoipa::path(
    get,
    path = "/api/features/{feature_id}/quota-pause",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = Option<QuotaPause>))
)]
pub async fn get_quota_pause_handler(
    State(state): State<SchedulesState>,
    Path(feature_id): Path<i64>,
) -> Result<Json<Option<QuotaPause>>, AppError> {
    Ok(Json(pauses::offered(&state.read_pool, feature_id).await?))
}

/// Accept the offer: a one-shot schedule resumes the conversation once the
/// limit has reset. 409 when it was already answered.
#[utoipa::path(
    post,
    path = "/api/features/{feature_id}/quota-pause/resume",
    params(("feature_id" = i64, Path,)),
    request_body = ScheduleQuotaResumeRequest,
    responses((status = 200, body = Schedule), (status = 409, description = "Already answered"))
)]
pub async fn schedule_quota_resume_handler(
    State(state): State<SchedulesState>,
    Path(feature_id): Path<i64>,
    Json(body): Json<ScheduleQuotaResumeRequest>,
) -> Result<Json<Schedule>, AppError> {
    let schedule = pauses::schedule_resume(
        &state.write_pool,
        feature_id,
        body.prompt,
        chrono::Utc::now(),
    )
    .await?;
    announce_changed(&state, &[schedule.id]);
    state.quotas.announce_pause(feature_id);
    Ok(Json(schedule))
}

/// Decline the offer.
#[utoipa::path(
    delete,
    path = "/api/features/{feature_id}/quota-pause",
    params(("feature_id" = i64, Path,)),
    responses((status = 200, body = QuotaPauseDismissed))
)]
pub async fn dismiss_quota_pause_handler(
    State(state): State<SchedulesState>,
    Path(feature_id): Path<i64>,
) -> Result<Json<QuotaPauseDismissed>, AppError> {
    let dismissed = pauses::dismiss(&state.write_pool, feature_id).await?;
    if dismissed {
        state.quotas.announce_pause(feature_id);
    }
    Ok(Json(QuotaPauseDismissed { dismissed }))
}

pub fn quotas_router() -> Router<SchedulesContext> {
    Router::new()
        .route("/api/quotas", get(get_account_quota_handler))
        .route("/api/quotas/refresh", post(refresh_account_quota_handler))
        .route(
            "/api/features/{feature_id}/quota-pause",
            get(get_quota_pause_handler).delete(dismiss_quota_pause_handler),
        )
        .route(
            "/api/features/{feature_id}/quota-pause/resume",
            post(schedule_quota_resume_handler),
        )
}
