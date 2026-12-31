use axum::extract::{Json, Path, Query, State};
use axum::routing::{get, post, put};
use axum::Router;
use serde::Deserialize;

use super::models::{
    SaveScheduleRequest, Schedule, ScheduleDeleted, ScheduleRunResult, SetScheduleEnabledRequest,
};
use super::repository::{self, ScheduleFilter};
use super::service;
use crate::error::AppError;
use crate::state::{SchedulesContext, SchedulesState};
use cadencr_mesh::launch_queue::announce_schedule_launches;
use cadencr_projects::features::provisional::attach;

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ListSchedulesParams {
    /// Only schedules targeting this conversation.
    pub feature_id: Option<i64>,
    /// Only schedules belonging to this project, whichever target kind they use.
    pub project_id: Option<i64>,
}

/// Every configured schedule, soonest first.
#[utoipa::path(
    get,
    path = "/api/schedules",
    params(ListSchedulesParams),
    responses((status = 200, body = Vec<Schedule>))
)]
pub async fn list_schedules_handler(
    State(state): State<SchedulesState>,
    Query(params): Query<ListSchedulesParams>,
) -> Result<Json<Vec<Schedule>>, AppError> {
    Ok(Json(
        repository::list(
            &state.read_pool,
            ScheduleFilter {
                feature_id: params.feature_id,
                project_id: params.project_id,
                owned_by_feature_id: None,
            },
        )
        .await?,
    ))
}

#[utoipa::path(
    post,
    path = "/api/schedules",
    request_body = SaveScheduleRequest,
    responses((status = 200, body = Schedule))
)]
pub async fn create_schedule_handler(
    State(state): State<SchedulesContext>,
    Json(body): Json<SaveScheduleRequest>,
) -> Result<Json<Schedule>, AppError> {
    let created = repository::insert(&state.write_pool, body).await?;
    attach_target(&state, &created).await?;
    Ok(Json(created))
}

/// A first message left for later is a first message: its conversation joins
/// its project now, since nobody may be there to choose one when it leaves.
async fn attach_target(state: &SchedulesContext, schedule: &Schedule) -> Result<(), AppError> {
    match schedule.target.feature_id {
        Some(feature_id) => attach(&state.projects, feature_id, None).await,
        None => Ok(()),
    }
}

/// Replace a schedule's rule. Run history is preserved.
#[utoipa::path(
    put,
    path = "/api/schedules/{id}",
    params(("id" = i64, Path,)),
    request_body = SaveScheduleRequest,
    responses((status = 200, body = Schedule))
)]
pub async fn update_schedule_handler(
    State(state): State<SchedulesContext>,
    Path(id): Path<i64>,
    Json(body): Json<SaveScheduleRequest>,
) -> Result<Json<Schedule>, AppError> {
    let saved = repository::update(&state.write_pool, id, body).await?;
    attach_target(&state, &saved.schedule).await?;
    announce_schedule_launches(&state.mesh, &saved.launches).await?;
    Ok(Json(saved.schedule))
}

#[utoipa::path(
    delete,
    path = "/api/schedules/{id}",
    params(("id" = i64, Path,)),
    responses((status = 200, body = ScheduleDeleted))
)]
pub async fn delete_schedule_handler(
    State(state): State<SchedulesContext>,
    Path(id): Path<i64>,
) -> Result<Json<ScheduleDeleted>, AppError> {
    let deleted = repository::delete(&state.write_pool, id).await?;
    announce_schedule_launches(&state.mesh, &deleted.launches).await?;
    Ok(Json(ScheduleDeleted {
        deleted: deleted.deleted,
    }))
}

/// Pause or resume a schedule without losing it.
#[utoipa::path(
    put,
    path = "/api/schedules/{id}/enabled",
    params(("id" = i64, Path,)),
    request_body = SetScheduleEnabledRequest,
    responses((status = 200, body = Schedule))
)]
pub async fn set_schedule_enabled_handler(
    State(state): State<SchedulesContext>,
    Path(id): Path<i64>,
    Json(body): Json<SetScheduleEnabledRequest>,
) -> Result<Json<Schedule>, AppError> {
    let saved = repository::set_enabled(&state.write_pool, id, body.enabled).await?;
    announce_schedule_launches(&state.mesh, &saved.launches).await?;
    Ok(Json(saved.schedule))
}

/// Fire a schedule immediately, without disturbing when it next fires.
#[utoipa::path(
    post,
    path = "/api/schedules/{id}/run",
    params(("id" = i64, Path,)),
    responses((status = 200, body = ScheduleRunResult))
)]
pub async fn run_schedule_handler(
    State(state): State<SchedulesContext>,
    Path(id): Path<i64>,
) -> Result<Json<ScheduleRunResult>, AppError> {
    Ok(Json(service::run_now(&state, id).await?))
}

pub fn schedules_router() -> Router<SchedulesContext> {
    Router::new()
        .route(
            "/api/schedules",
            get(list_schedules_handler).post(create_schedule_handler),
        )
        .route(
            "/api/schedules/{id}",
            put(update_schedule_handler).delete(delete_schedule_handler),
        )
        .route(
            "/api/schedules/{id}/enabled",
            put(set_schedule_enabled_handler),
        )
        .route("/api/schedules/{id}/run", post(run_schedule_handler))
}

#[cfg(test)]
mod tests {
    use super::super::repository::test_support::{daily_new_conversation, once_into_conversation};
    use super::*;
    use cadencr_projects::features::models::FeatureStatus;

    /// Conversation 5 has not started; its project can still change.
    async fn context() -> SchedulesContext {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p'); \
             INSERT INTO features (id, project_id, title, status) VALUES (5, 1, '', 'provisional')",
        )
        .execute(&pool)
        .await
        .unwrap();
        SchedulesContext::quiet(pool)
    }

    async fn status(context: &SchedulesContext) -> FeatureStatus {
        sqlx::query_scalar("SELECT status FROM features WHERE id = 5")
            .fetch_one(&context.read_pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_first_message_left_for_later_joins_the_conversation_to_its_project() {
        let context = context().await;
        let later = once_into_conversation(5, "2999-01-01T09:00:00Z");
        let created = create_schedule_handler(State(context.clone()), Json(later)).await;
        assert!(created.is_ok());
        assert_eq!(status(&context).await, FeatureStatus::Active);
    }

    #[tokio::test]
    async fn a_schedule_of_the_project_leaves_a_new_conversation_alone() {
        let context = context().await;
        let daily = daily_new_conversation(1, "09:00");
        let created = create_schedule_handler(State(context.clone()), Json(daily)).await;
        assert!(created.is_ok());
        assert_eq!(status(&context).await, FeatureStatus::Provisional);
    }
}
