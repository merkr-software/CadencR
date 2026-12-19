//! A client's key for a conversation it asks this machine to create: another
//! machine's desktop starting a conversation here over the network, whose
//! answer can be lost after the conversation was made. The same key never
//! makes a second conversation, and can be looked up to know whether the
//! first request made one (docs/MESH.md, "Remote conversations").

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use sqlx::SqlitePool;

use super::deletion::forget_deleted_feature;
use super::models::{CreateFeatureResponse, Feature, SuccessResponse};
use super::repository::{delete_feature_rows, has_messages};
use super::service::{self, insert_feature_with_worktree, NewFeature};
use crate::app_state::AppState;
use crate::error::AppError;
use crate::shared::cross_machine_id::canonical_client_uuid;

/// A launch key, as a client sends it: a UUID, kept in its canonical form.
pub fn parse(raw: &str) -> Result<String, AppError> {
    canonical_client_uuid(raw, "launch_key")
}

async fn feature_of(
    conn: &mut sqlx::SqliteConnection,
    key: &str,
) -> Result<Option<(i64, i64)>, AppError> {
    Ok(sqlx::query_as(
        "SELECT f.id, f.project_id FROM feature_launch_keys k
         JOIN features f ON f.id = k.feature_id WHERE k.launch_key = ?",
    )
    .bind(key)
    .fetch_optional(conn)
    .await?)
}

/// Whether another machine started the conversation `feature_id` here: its
/// composer under a launch key, or a launch it handed over or queued.
pub async fn started_elsewhere(pool: &SqlitePool, feature_id: i64) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM feature_launch_keys WHERE feature_id = ?1)
             OR EXISTS (SELECT 1 FROM mesh_spawn_requests WHERE feature_id = ?1)",
    )
    .bind(feature_id)
    .fetch_one(pool)
    .await?)
}

/// The conversation `key` already made in the project `project_id`, if any.
/// A key used in another project is left to [`create_with_key`] to refuse.
pub async fn made_in(
    pool: &SqlitePool,
    key: &str,
    project_id: i64,
) -> Result<Option<CreateFeatureResponse>, AppError> {
    let mut conn = pool.acquire().await?;
    Ok(feature_of(&mut conn, key)
        .await?
        .filter(|(_, project)| *project == project_id)
        .map(|(id, _)| CreateFeatureResponse { id }))
}

/// Create the conversation under `key`, or answer the one the key already
/// made. `true` when this call created it.
pub async fn create_with_key(
    pool: &SqlitePool,
    feature: NewFeature,
    key: &str,
) -> Result<(CreateFeatureResponse, bool), AppError> {
    let project_id = feature.project_id;
    // Answered before the placement is checked: what the first request made
    // may have changed what can be made here since.
    if let Some(made) = made_in(pool, key, project_id).await? {
        return Ok((made, false));
    }
    let feature = feature.validated(pool).await?;
    // The write pool runs one transaction at a time: a repeat waits for the
    // first request's commit, then finds its conversation.
    let mut tx = pool.begin().await?;
    if let Some((id, existing_project)) = feature_of(&mut tx, key).await? {
        if existing_project != project_id {
            return Err(AppError::coded(
                StatusCode::CONFLICT,
                "FEATURE_LAUNCH_KEY_TAKEN",
                "This launch key already made a conversation in another project.",
            ));
        }
        return Ok((CreateFeatureResponse { id }, false));
    }
    let created = insert_feature_with_worktree(&mut tx, feature).await?;
    sqlx::query("INSERT INTO feature_launch_keys (launch_key, feature_id) VALUES (?, ?)")
        .bind(key)
        .bind(created.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((created, true))
}

/// The conversation a launch key made, or `404 FEATURE_LAUNCH_KEY_UNKNOWN`
/// when it made none (or it was deleted since).
#[utoipa::path(get, path = "/api/features/by-launch-key/{key}",
    params(("key" = String, Path, description = "The launch key the client sent")),
    responses(
        (status = 200, body = Feature),
        (status = 400, description = "Not a UUID"),
        (status = 404, description = "FEATURE_LAUNCH_KEY_UNKNOWN"),
    ))]
pub async fn get_feature_by_launch_key_handler(
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<Json<Feature>, AppError> {
    let key = parse(&key)?;
    let mut conn = state.read_pool.acquire().await?;
    let found = feature_of(&mut conn, &key).await?;
    drop(conn);
    let (id, _) = found.ok_or_else(unknown_key)?;
    service::get_by_id(&state.read_pool, id)
        .await?
        .map(Json)
        .ok_or_else(unknown_key)
}

fn unknown_key() -> AppError {
    AppError::coded(
        StatusCode::NOT_FOUND,
        "FEATURE_LAUNCH_KEY_UNKNOWN",
        "No conversation was created with this launch key.",
    )
}

/// What [`discard_unused`] did with the conversation a launch key made.
#[derive(Debug, PartialEq, Eq)]
pub enum Discarded {
    /// Deleted: no prompt was ever sent in it.
    Deleted(i64),
    /// Kept: someone already sent a prompt in it (from any client).
    InUse,
    /// The key made none, or it was deleted since.
    Unknown,
}

/// Delete the conversation `key` made, only while nobody ever sent a prompt
/// in it. The check and the delete share one write transaction: a prompt is
/// persisted on the same write pool before any turn starts, so a client that
/// opened the conversation from its list meanwhile either sent its prompt
/// first (kept) or finds it gone (never half-used).
pub async fn discard_unused(pool: &SqlitePool, key: &str) -> Result<Discarded, AppError> {
    let mut tx = pool.begin().await?;
    let Some((id, _)) = feature_of(&mut tx, key).await? else {
        return Ok(Discarded::Unknown);
    };
    if has_messages(&mut tx, id).await? {
        return Ok(Discarded::InUse);
    }
    delete_feature_rows(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Discarded::Deleted(id))
}

/// Cancel a launch: delete the conversation its key made, unless a prompt was
/// already sent in it (`409 FEATURE_LAUNCH_IN_USE`, it stays). The launch's
/// client cannot tell otherwise: every client was told about it when it was made.
#[utoipa::path(delete, path = "/api/features/by-launch-key/{key}",
    params(("key" = String, Path, description = "The launch key the client sent")),
    responses(
        (status = 200, body = SuccessResponse),
        (status = 400, description = "Not a UUID"),
        (status = 404, description = "FEATURE_LAUNCH_KEY_UNKNOWN"),
        (status = 409, description = "FEATURE_LAUNCH_IN_USE: a prompt was sent in it, kept"),
    ))]
pub async fn discard_unused_launch_handler(
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<Json<SuccessResponse>, AppError> {
    let key = parse(&key)?;
    let id = match discard_unused(&state.write_pool, &key).await? {
        Discarded::Deleted(id) => id,
        Discarded::Unknown => return Err(unknown_key()),
        Discarded::InUse => {
            return Err(AppError::coded(
                StatusCode::CONFLICT,
                "FEATURE_LAUNCH_IN_USE",
                "A prompt was already sent in this conversation: it was kept.",
            ))
        }
    };
    // No worker to settle: a worker is spawned by a prompt, which kept it. A
    // first `!command` asking for a new worktree starts its setup before it
    // saves a message: cancelled now that nobody can start this conversation.
    crate::domain::workflow::worktree::cancel_setups(&state.worktree_setup_runs, &[id]).await;
    // Another client may have opened its editor from the list meanwhile.
    if let Err(error) = state.neovim_manager.stop(id).await {
        tracing::debug!(%error, feature_id = id, "no neovim to stop after a discarded launch");
    }
    forget_deleted_feature(&state, id).await?;
    Ok(Json(SuccessResponse { success: true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool_with_project() -> (SqlitePool, i64, i64) {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        let mut ids = Vec::new();
        for name in ["p", "q"] {
            let id: i64 =
                sqlx::query_scalar("INSERT INTO projects (name, path) VALUES (?, ?) RETURNING id")
                    .bind(name)
                    .bind(format!("/tmp/{name}"))
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            ids.push(id);
        }
        (pool, ids[0], ids[1])
    }

    fn new_feature(project_id: i64) -> NewFeature {
        NewFeature {
            project_id,
            title: None,
            type_: Some("ws-session".into()),
            worktree_mode: Some("skip".into()),
            reuse_branch: None,
            base_branch: None,
        }
    }

    async fn feature_count(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM features")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_repeated_request_finds_the_conversation_its_key_made() {
        let (pool, project, _) = pool_with_project().await;
        let key = parse("6F1C2B9E-1A2B-4C3D-8E9F-0A1B2C3D4E5F").unwrap();
        let (first, created) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        assert!(created);
        let (again, created) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        assert!(!created);
        assert_eq!(again.id, first.id);
        assert_eq!(feature_count(&pool).await, 1);
    }

    #[tokio::test]
    async fn a_key_finds_what_it_made_only_in_its_own_project() {
        let (pool, project, other) = pool_with_project().await;
        let key = parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let found = |project| {
            let (pool, key) = (pool.clone(), key.clone());
            async move {
                made_in(&pool, &key, project)
                    .await
                    .unwrap()
                    .map(|made| made.id)
            }
        };
        assert_eq!(found(project).await, None);
        let (made, _) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        assert_eq!(found(project).await, Some(made.id));
        assert_eq!(found(other).await, None);
    }

    #[tokio::test]
    async fn a_key_made_in_one_project_is_refused_in_another() {
        let (pool, project, other) = pool_with_project().await;
        let key = parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        let error = create_with_key(&pool, new_feature(other), &key)
            .await
            .unwrap_err();
        assert_eq!(error.code(), "FEATURE_LAUNCH_KEY_TAKEN");
    }

    #[tokio::test]
    async fn a_deleted_conversation_frees_its_key() {
        let (pool, project, _) = pool_with_project().await;
        let key = parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let (made, _) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        service::delete_feature(&pool, &pool, made.id)
            .await
            .unwrap();
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM feature_launch_keys")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(rows, 0);
        // The key makes a new conversation again, instead of a primary-key error.
        let (again, created) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        assert!(created);
        assert_ne!(again.id, made.id);
    }

    async fn send_prompt_in(pool: &SqlitePool, feature_id: i64) {
        let session: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type) VALUES (?, 'session') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content) VALUES (?, 'user', 'hi')",
        )
        .bind(session)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_cancelled_launch_deletes_its_conversation_while_unused() {
        let (pool, project, _) = pool_with_project().await;
        let key = parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let (made, _) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        assert_eq!(
            discard_unused(&pool, &key).await.unwrap(),
            Discarded::Deleted(made.id)
        );
        assert_eq!(feature_count(&pool).await, 0);
        assert_eq!(
            discard_unused(&pool, &key).await.unwrap(),
            Discarded::Unknown
        );
    }

    #[tokio::test]
    async fn a_cancelled_launch_keeps_a_conversation_another_client_started() {
        let (pool, project, _) = pool_with_project().await;
        let key = parse(&uuid::Uuid::new_v4().to_string()).unwrap();
        let (made, _) = create_with_key(&pool, new_feature(project), &key)
            .await
            .unwrap();
        send_prompt_in(&pool, made.id).await;
        assert_eq!(discard_unused(&pool, &key).await.unwrap(), Discarded::InUse);
        assert_eq!(feature_count(&pool).await, 1);
    }

    #[test]
    fn a_key_that_is_not_a_uuid_is_refused() {
        assert!(parse("not-a-uuid").is_err());
    }
}
