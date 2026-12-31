//! The files attached to a conversation's unsent prompt.
//!
//! Saved like its text, so they outlive the app and show on every device. A
//! conversation's settings only say whether it has some
//! (`DRAFT_ATTACHMENTS_KEY`), and the list only names them: their bytes, up to
//! 20 MB each, are read one file at a time.

use std::future::Future;

use axum::extract::{DefaultBodyLimit, Json, Path, State};
use axum::routing::get;
use axum::Router;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use utoipa::ToSchema;

use super::models::SuccessResponse;
use super::provisional::drafts::announcing;
use crate::error::AppError;
use crate::feature_events::FeatureEventAction;
use crate::state::{ProjectsContext, ProjectsState};

/// The composer takes files up to 20 MB; base64 makes them a third larger.
const MAX_BODY_BYTES: usize = 28 * 1024 * 1024;

/// How the prompt will carry the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum DraftAttachmentKind {
    Image,
    Document,
    Text,
    Audio,
    Resource,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct SaveDraftAttachmentRequest {
    pub file_name: String,
    pub mime_type: String,
    pub kind: DraftAttachmentKind,
    /// Base64.
    pub data: String,
}

#[derive(Debug, PartialEq, Eq, Serialize, ToSchema, sqlx::FromRow)]
pub struct DraftAttachment {
    /// The one its composer gave it.
    pub id: String,
    pub file_name: String,
    pub mime_type: String,
    pub kind: DraftAttachmentKind,
}

#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct DraftAttachmentContent {
    /// Base64.
    pub data: String,
}

/// Whether conversation `feature_id` has some.
pub(super) async fn any(pool: &SqlitePool, feature_id: i64) -> Result<bool, AppError> {
    let sql = "SELECT EXISTS (SELECT 1 FROM draft_attachments WHERE feature_id = ?)";
    Ok(sqlx::query_scalar(sql)
        .bind(feature_id)
        .fetch_one(pool)
        .await?)
}

/// In the order they were attached.
async fn list(pool: &SqlitePool, feature_id: i64) -> Result<Vec<DraftAttachment>, AppError> {
    Ok(sqlx::query_as(
        "SELECT client_id AS id, file_name, mime_type, kind FROM draft_attachments \
         WHERE feature_id = ? ORDER BY draft_attachments.id",
    )
    .bind(feature_id)
    .fetch_all(pool)
    .await?)
}

async fn content(pool: &SqlitePool, feature_id: i64, id: &str) -> Result<String, AppError> {
    let sql = "SELECT data FROM draft_attachments WHERE feature_id = ? AND client_id = ?";
    let data: Vec<u8> = sqlx::query_scalar(sql)
        .bind(feature_id)
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("draft attachment {id} not found")))?;
    off_the_runtime(move || STANDARD.encode(data)).await
}

/// Saving one again changes nothing: a file does not change once attached.
async fn save(
    pool: &SqlitePool,
    feature_id: i64,
    id: &str,
    attachment: SaveDraftAttachmentRequest,
) -> Result<(), AppError> {
    let encoded = attachment.data;
    let data = off_the_runtime(move || STANDARD.decode(encoded))
        .await?
        .map_err(|error| AppError::BadRequest(format!("data is not base64: {error}")))?;
    let saved = sqlx::query(
        "INSERT INTO draft_attachments (feature_id, client_id, file_name, mime_type, kind, data) \
         SELECT id, ?, ?, ?, ?, ? FROM features WHERE id = ? \
         ON CONFLICT (feature_id, client_id) DO UPDATE SET file_name = excluded.file_name",
    )
    .bind(id)
    .bind(attachment.file_name)
    .bind(attachment.mime_type)
    .bind(attachment.kind)
    .bind(data)
    .bind(feature_id)
    .execute(pool)
    .await?;
    if saved.rows_affected() == 0 {
        return Err(AppError::NotFound(format!(
            "conversation {feature_id} not found"
        )));
    }
    Ok(())
}

/// Tens of megabytes to convert: other requests do not wait behind it.
async fn off_the_runtime<T: Send + 'static>(
    convert: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(convert)
        .await
        .map_err(|error| AppError::internal(format!("attachment conversion failed: {error}")))
}

async fn delete(pool: &SqlitePool, feature_id: i64, id: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM draft_attachments WHERE feature_id = ? AND client_id = ?")
        .bind(feature_id)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Run `write`, and tell every client when conversation `id` got its first file
/// or lost its last: one sent from another screen must leave this one's composer.
async fn telling_clients(
    state: &ProjectsState,
    id: i64,
    write: impl Future<Output = Result<(), AppError>>,
) -> Result<(), AppError> {
    let before = any(&state.read_pool, id).await?;
    announcing(state, id, write).await?;
    if any(&state.read_pool, id).await? != before {
        state
            .feature_events_tx
            .emit(id, None, FeatureEventAction::Attachments);
    }
    Ok(())
}

/// The files attached to a conversation's unsent prompt, without their content.
#[utoipa::path(get, path = "/api/features/{id}/draft-attachments",
    params(("id" = i64, Path,)),
    responses((status = 200, body = Vec<DraftAttachment>)))]
pub async fn list_draft_attachments_handler(
    State(state): State<ProjectsState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<DraftAttachment>>, AppError> {
    Ok(Json(list(&state.read_pool, id).await?))
}

/// The content of a file attached to a conversation's unsent prompt.
#[utoipa::path(get, path = "/api/features/{id}/draft-attachments/{attachment_id}",
    params(("id" = i64, Path,), ("attachment_id" = String, Path,)),
    responses(
        (status = 200, body = DraftAttachmentContent),
        (status = 404, description = "No longer attached"),
    ))]
pub async fn get_draft_attachment_handler(
    State(state): State<ProjectsState>,
    Path((id, attachment_id)): Path<(i64, String)>,
) -> Result<Json<DraftAttachmentContent>, AppError> {
    let data = content(&state.read_pool, id, &attachment_id).await?;
    Ok(Json(DraftAttachmentContent { data }))
}

/// Save a file attached to a conversation's unsent prompt.
#[utoipa::path(put, path = "/api/features/{id}/draft-attachments/{attachment_id}",
    params(("id" = i64, Path,), ("attachment_id" = String, Path,)),
    request_body = SaveDraftAttachmentRequest,
    responses(
        (status = 200, body = SuccessResponse),
        (status = 404, description = "Conversation not found"),
    ))]
pub async fn save_draft_attachment_handler(
    State(state): State<ProjectsState>,
    Path((id, attachment_id)): Path<(i64, String)>,
    Json(body): Json<SaveDraftAttachmentRequest>,
) -> Result<Json<SuccessResponse>, AppError> {
    let save = save(&state.write_pool, id, &attachment_id, body);
    telling_clients(&state, id, save).await?;
    Ok(Json(SuccessResponse { success: true }))
}

/// Forget a file no longer attached: removed, or sent. One already gone is a success.
#[utoipa::path(delete, path = "/api/features/{id}/draft-attachments/{attachment_id}",
    params(("id" = i64, Path,), ("attachment_id" = String, Path,)),
    responses((status = 200, body = SuccessResponse)))]
pub async fn delete_draft_attachment_handler(
    State(state): State<ProjectsState>,
    Path((id, attachment_id)): Path<(i64, String)>,
) -> Result<Json<SuccessResponse>, AppError> {
    let delete = delete(&state.write_pool, id, &attachment_id);
    telling_clients(&state, id, delete).await?;
    Ok(Json(SuccessResponse { success: true }))
}

pub fn draft_attachment_routes() -> Router<ProjectsContext> {
    Router::new()
        .route(
            "/api/features/{id}/draft-attachments",
            get(list_draft_attachments_handler),
        )
        .route(
            "/api/features/{id}/draft-attachments/{attachment_id}",
            get(get_draft_attachment_handler)
                .put(save_draft_attachment_handler)
                .delete(delete_draft_attachment_handler)
                .layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::provisional::drafts;
    use crate::features::repository::delete_feature_rows;

    async fn pool() -> SqlitePool {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p'); \
             INSERT INTO features (id, project_id, title, status) VALUES \
             (5, 1, '', 'provisional'), (6, 1, 'S', 'active')",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    fn image(name: &str) -> SaveDraftAttachmentRequest {
        SaveDraftAttachmentRequest {
            file_name: name.to_owned(),
            mime_type: "image/png".to_owned(),
            kind: DraftAttachmentKind::Image,
            data: STANDARD.encode(name),
        }
    }

    async fn names(pool: &SqlitePool, id: i64) -> Vec<String> {
        let attachments = list(pool, id).await.unwrap();
        attachments.into_iter().map(|a| a.file_name).collect()
    }

    #[tokio::test]
    async fn files_come_back_as_attached_and_go_with_their_conversation() {
        let pool = pool().await;
        for name in ["b", "a"] {
            save(&pool, 5, name, image(name)).await.unwrap();
        }
        save(&pool, 6, "a", image("other")).await.unwrap();
        // Sent twice, after a lost reply.
        save(&pool, 5, "b", image("b")).await.unwrap();
        assert_eq!(names(&pool, 5).await, ["b", "a"]);
        let first = list(&pool, 5).await.unwrap().remove(0);
        assert_eq!(first.id, "b");
        assert_eq!(content(&pool, 5, "b").await.unwrap(), STANDARD.encode("b"));

        delete(&pool, 5, "b").await.unwrap();
        delete(&pool, 5, "b").await.unwrap();
        let gone = content(&pool, 5, "b").await.unwrap_err();
        assert!(matches!(gone, AppError::NotFound(_)));
        assert_eq!(names(&pool, 5).await, ["a"]);

        let mut conn = pool.acquire().await.unwrap();
        delete_feature_rows(&mut conn, 5).await.unwrap();
        drop(conn);
        assert!(!any(&pool, 5).await.unwrap());
        assert_eq!(names(&pool, 6).await, ["other"]);
    }

    #[tokio::test]
    async fn a_missing_conversation_or_unreadable_file_is_refused() {
        let pool = pool().await;
        let missing = save(&pool, 99, "a", image("a")).await.unwrap_err();
        assert!(matches!(missing, AppError::NotFound(_)));
        let mut unreadable = image("a");
        unreadable.data = "not base64!".to_owned();
        let refused = save(&pool, 5, "a", unreadable).await.unwrap_err();
        assert!(matches!(refused, AppError::BadRequest(_)));
    }

    /// An image alone makes a draft, on every client.
    #[tokio::test]
    async fn an_image_alone_shows_the_draft_and_its_settings_say_so() {
        let state = ProjectsContext::quiet(pool().await);
        let pool = state.read_pool.clone();
        let mut events = state.feature_events_tx.subscribe();
        announcing(&state, 5, save(&pool, 5, "a", image("a")))
            .await
            .unwrap();
        assert!(events.try_recv().is_ok());
        assert_eq!(drafts::list(&pool).await.unwrap().len(), 1);
        announcing(&state, 5, save(&pool, 5, "b", image("b")))
            .await
            .unwrap();
        assert!(events.try_recv().is_err(), "it was shown already");
        for id in ["a", "b"] {
            announcing(&state, 5, delete(&pool, 5, id)).await.unwrap();
        }
        assert!(events.try_recv().is_ok());
        assert!(drafts::list(&pool).await.unwrap().is_empty());
    }
    /// Sent from one screen, they leave the others, once the conversation started too.
    #[tokio::test]
    async fn clients_hear_of_the_first_file_and_of_the_last() {
        let state = ProjectsContext::quiet(pool().await);
        let pool = state.read_pool.clone();
        sqlx::query("UPDATE features SET status = 'active' WHERE id = 5")
            .execute(&pool)
            .await
            .unwrap();
        let mut events = state.feature_events_tx.subscribe();
        let mut told = || match events.try_recv() {
            Ok(event) => matches!(event.action, FeatureEventAction::Attachments),
            Err(_) => false,
        };
        for (name, expected) in [("a", true), ("b", false)] {
            telling_clients(&state, 5, save(&pool, 5, name, image(name)))
                .await
                .unwrap();
            assert_eq!(told(), expected, "saved {name}");
        }
        for (name, expected) in [("a", false), ("b", true)] {
            telling_clients(&state, 5, delete(&pool, 5, name))
                .await
                .unwrap();
            assert_eq!(told(), expected, "deleted {name}");
        }
    }
}
