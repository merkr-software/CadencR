//! The folders a request names by project and feature.

use std::path::PathBuf;

use sqlx::SqlitePool;

use super::resolve_feature_dir_in_project;
use crate::error::AppError;

/// Refuse a feature that is not one of the project's.
pub async fn ensure_feature_belongs_to_project(
    pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
) -> Result<(), AppError> {
    let actual_project_id: Option<i64> =
        sqlx::query_scalar("SELECT project_id FROM features WHERE id = ?")
            .bind(feature_id)
            .fetch_optional(pool)
            .await?;
    match actual_project_id {
        Some(actual) if actual == project_id => Ok(()),
        Some(_) => Err(AppError::BadRequest(format!(
            "Feature {feature_id} does not belong to project {project_id}"
        ))),
        None => Err(AppError::NotFound(format!(
            "Feature not found: {feature_id}"
        ))),
    }
}

pub(crate) async fn canonicalize_project_root(
    project_id: i64,
    path: &str,
) -> Result<PathBuf, AppError> {
    tokio::fs::canonicalize(path)
        .await
        .map_err(|e| AppError::BadRequest(format!("cannot resolve project {project_id} root: {e}")))
}

/// Resolve a project id to its on-disk canonical root. Returns
/// `AppError::NotFound` if the id is unknown and `AppError::BadRequest` if the
/// stored path can no longer be canonicalized (project was moved or removed).
pub async fn resolve_project_root(pool: &SqlitePool, project_id: i64) -> Result<PathBuf, AppError> {
    let row: Option<(String,)> = sqlx::query_as("SELECT path FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_optional(pool)
        .await?;
    let (path,) =
        row.ok_or_else(|| AppError::NotFound(format!("project {project_id} not found")))?;
    canonicalize_project_root(project_id, &path).await
}

/// Resolve the on-disk root a feature's editor should operate against. If the
/// feature has an assigned worktree we require it to be available. A supplied
/// feature must belong to the supplied project.
pub async fn resolve_feature_editor_root(
    pool: &SqlitePool,
    project_id: i64,
    feature_id: Option<i64>,
) -> Result<PathBuf, AppError> {
    if let Some(fid) = feature_id {
        ensure_feature_belongs_to_project(pool, fid, project_id).await?;
    }

    let project_root = resolve_project_root(pool, project_id).await?;
    resolve_editor_root_for_project(pool, project_root, feature_id).await
}

pub(crate) async fn resolve_editor_root_for_project(
    pool: &SqlitePool,
    project_root: PathBuf,
    feature_id: Option<i64>,
) -> Result<PathBuf, AppError> {
    if let Some(fid) = feature_id {
        let dir =
            resolve_feature_dir_in_project(pool, fid, &project_root.to_string_lossy()).await?;
        let cwd = dir.cwd()?;
        if dir.linked_root().is_some() {
            return tokio::fs::canonicalize(cwd).await.map_err(|e| {
                AppError::BadRequest(format!("cannot resolve feature {fid} worktree root: {e}"))
            });
        }
    }
    Ok(project_root)
}
