//! A conversation looked up by its cross-machine id.

use axum::extract::{Path, State};
use axum::Json;

use super::models::Feature;
use super::service;
use crate::domain::projects::state::ProjectsState;
use crate::error::AppError;
use crate::shared::cross_machine_id::{canonical_client_uuid, feature_by_uuid};

/// The conversation `uuid` names on this machine: a link from another
/// machine's transcript to one that runs here opens it by that id.
#[utoipa::path(get, path = "/api/features/by-uuid/{uuid}",
    params(("uuid" = String, Path, description = "The conversation's cross-machine id")),
    responses(
        (status = 200, body = Feature),
        (status = 400, description = "Not a UUID"),
        (status = 404, description = "FEATURE_UUID_UNKNOWN"),
    ))]
pub async fn get_feature_by_uuid_handler(
    State(state): State<ProjectsState>,
    Path(uuid): Path<String>,
) -> Result<Json<Feature>, AppError> {
    let uuid = canonical_client_uuid(&uuid, "uuid")?;
    let id = feature_by_uuid(&state.read_pool, &uuid).await?;
    service::get_by_id(&state.read_pool, id)
        .await?
        .map(Json)
        .ok_or_else(|| AppError::NotFound(format!("conversation {id} not found")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_conversation_is_found_by_its_uuid_in_any_spelling() {
        let pool = crate::shared::test_db::migrated_pool().await;
        let project: i64 = sqlx::query_scalar(
            "INSERT INTO projects (name, path) VALUES ('p', '/tmp/p') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let uuid = crate::shared::cross_machine_id::new_uuid();
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status, uuid) VALUES (?, 'one', 'active', ?) RETURNING id",
        )
        .bind(project)
        .bind(&uuid)
        .fetch_one(&pool)
        .await
        .unwrap();
        let spelled = canonical_client_uuid(&uuid.to_uppercase(), "uuid").unwrap();
        assert_eq!(feature_by_uuid(&pool, &spelled).await.unwrap(), id);
        let other = crate::shared::cross_machine_id::new_uuid();
        let error = feature_by_uuid(&pool, &other).await.unwrap_err();
        assert!(format!("{error:?}").contains("FEATURE_UUID_UNKNOWN"));
    }
}
