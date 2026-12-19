use std::collections::HashMap;

use sqlx::SqlitePool;

use super::models::{
    ArchivePreview, ArchiveProjectSessionsResponse, CreateFeatureResponse, Feature,
    FeatureActivity, FeatureModelSettings, FeatureProviderSettings, FeatureSetting, FeatureStatus,
    IsEmptyResponse, WorkingDirResponse,
};
use super::repository;
use crate::error::AppError;

pub async fn list_by_project(
    pool: &SqlitePool,
    project_id: i64,
    include_archived: bool,
) -> Result<Vec<Feature>, AppError> {
    repository::list_by_project(pool, project_id, include_archived).await
}

pub async fn list_archived_by_project(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Vec<Feature>, AppError> {
    repository::list_archived_by_project(pool, project_id).await
}

pub async fn count_archived_by_project(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<i64, AppError> {
    repository::count_archived_by_project(pool, project_id).await
}

pub async fn list_labels_by_project(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Vec<String>, AppError> {
    repository::list_labels_by_project(pool, project_id).await
}

pub async fn list_pinned(pool: &SqlitePool) -> Result<Vec<Feature>, AppError> {
    repository::list_pinned(pool).await
}

pub async fn list_recent(pool: &SqlitePool, limit: i64) -> Result<Vec<Feature>, AppError> {
    repository::list_recent(pool, limit).await
}

pub async fn list_active(pool: &SqlitePool) -> Result<Vec<Feature>, AppError> {
    repository::list_active(pool).await
}

pub async fn get_by_id(pool: &SqlitePool, id: i64) -> Result<Option<Feature>, AppError> {
    repository::get_by_id(pool, id).await
}

pub async fn ensure_belongs_to_project(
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

pub async fn list_activity(
    pool: &SqlitePool,
    project_id: i64,
    include_archived: bool,
    terminal_counts: HashMap<i64, i64>,
    custom_action_counts: HashMap<i64, i64>,
) -> Result<Vec<FeatureActivity>, AppError> {
    let mut totals: HashMap<i64, i64> = HashMap::new();
    for (feature_id, count) in terminal_counts.into_iter().chain(custom_action_counts) {
        if count > 0 {
            *totals.entry(feature_id).or_insert(0) += count;
        }
    }
    if totals.is_empty() {
        return Ok(Vec::new());
    }
    let candidate_ids: Vec<i64> = totals.keys().copied().collect();
    let feature_ids =
        repository::filter_ids_by_project(pool, project_id, include_archived, &candidate_ids)
            .await?;
    Ok(feature_ids
        .into_iter()
        .filter_map(|feature_id| {
            let shell_count = totals.get(&feature_id).copied().unwrap_or_default();
            (shell_count > 0).then_some(FeatureActivity {
                feature_id,
                shell_count,
            })
        })
        .collect())
}

/// Create a feature row and persist worktree-mode preferences atomically so a
/// failed settings write cannot leave a partially configured feature behind.
pub async fn create_feature_with_worktree(
    pool: &SqlitePool,
    project_id: i64,
    title: Option<String>,
    type_: Option<String>,
    worktree_mode: Option<String>,
    reuse_branch: Option<String>,
    base_branch: Option<String>,
) -> Result<CreateFeatureResponse, AppError> {
    let feature = NewFeature {
        project_id,
        title,
        type_,
        worktree_mode,
        reuse_branch,
        base_branch,
    };
    create_new_feature(pool, feature).await
}

/// [`insert_feature_with_worktree`] in a transaction of its own, once the
/// placement is checked.
pub async fn create_new_feature(
    pool: &SqlitePool,
    feature: NewFeature,
) -> Result<CreateFeatureResponse, AppError> {
    let feature = feature.validated(pool).await?;
    let mut tx = pool.begin().await?;
    let created = insert_feature_with_worktree(&mut tx, feature).await?;
    tx.commit().await?;
    Ok(created)
}

/// A conversation about to be created, as [`create_feature_with_worktree`]
/// takes it.
pub struct NewFeature {
    pub project_id: i64,
    pub title: Option<String>,
    pub type_: Option<String>,
    pub worktree_mode: Option<String>,
    pub reuse_branch: Option<String>,
    pub base_branch: Option<String>,
}

impl NewFeature {
    /// Normalize the placement and check the project before any caller can
    /// persist a worktree request. It may run Git: call it before opening
    /// the transaction the conversation is inserted in.
    pub async fn validated(self, pool: &SqlitePool) -> Result<Self, AppError> {
        let (worktree_mode, reuse_branch) = super::worktree_validation::validate_creation(
            pool,
            self.project_id,
            &self.worktree_mode,
            &self.reuse_branch,
            self.base_branch.as_deref(),
        )
        .await?;
        Ok(Self {
            worktree_mode,
            reuse_branch,
            ..self
        })
    }
}

/// Insert a [`NewFeature::validated`] conversation in `tx`, so a caller can commit it together with
/// what refers to it. An untitled one is numbered in `tx` too, so the
/// caller's write connection is the only one it needs.
pub async fn insert_feature_with_worktree(
    tx: &mut sqlx::SqliteConnection,
    feature: NewFeature,
) -> Result<CreateFeatureResponse, AppError> {
    let NewFeature {
        project_id,
        title,
        type_,
        worktree_mode,
        reuse_branch,
        base_branch,
    } = feature;
    // After the ws-feature removal the only valid feature type is ws-session.
    // Reject any other value defensively in case an old client tries to
    // create one.
    let type_str = type_.as_deref().unwrap_or("ws-session");
    if type_str != "ws-session" {
        return Err(AppError::BadRequest(format!(
            "Unsupported feature type '{type_str}'. Only 'ws-session' is supported."
        )));
    }
    let title = match title {
        Some(t) if !t.trim().is_empty() => t,
        _ => {
            let max_num = repository::get_max_session_num(&mut *tx, project_id).await?;
            format!("Session {}", max_num + 1)
        }
    };
    let result = sqlx::query(
        "INSERT INTO features (project_id, title, status, type, uuid) VALUES (?, ?, 'active', ?, ?)",
    )
    .bind(project_id)
    .bind(&title)
    .bind(type_str)
    .bind(crate::shared::cross_machine_id::new_uuid())
    .execute(&mut *tx)
    .await?;
    let id = result.last_insert_rowid();
    if let Some(mode) = worktree_mode.as_deref() {
        repository::upsert_feature_setting(&mut *tx, id, "worktree_mode", mode).await?;
    }
    if let Some(branch) = reuse_branch.as_deref() {
        repository::upsert_feature_setting(&mut *tx, id, "worktree_reuse_branch", branch).await?;
    }
    if let Some(branch) = base_branch.as_deref() {
        repository::upsert_feature_setting(&mut *tx, id, "worktree_base_branch", branch).await?;
    }
    Ok(CreateFeatureResponse { id })
}

pub async fn update_title_manually(
    pool: &SqlitePool,
    id: i64,
    title: &str,
) -> Result<(), AppError> {
    repository::update_title_manually(pool, id, title).await
}

pub async fn update_status(
    pool: &SqlitePool,
    id: i64,
    status: FeatureStatus,
) -> Result<Vec<i64>, AppError> {
    repository::update_status(pool, id, status).await
}

pub async fn archive_preview(pool: &SqlitePool, id: i64) -> Result<ArchivePreview, AppError> {
    super::archive::preview(pool, id).await
}

pub async fn archive_project_sessions(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<(ArchiveProjectSessionsResponse, Vec<i64>), AppError> {
    super::archive::archive_project_sessions(pool, project_id).await
}

pub async fn update_label(pool: &SqlitePool, id: i64, label: Option<&str>) -> Result<(), AppError> {
    repository::update_label(pool, id, label).await
}

pub async fn set_pinned(pool: &SqlitePool, id: i64, is_pinned: bool) -> Result<(), AppError> {
    repository::set_pinned(pool, id, is_pinned).await
}

pub async fn is_empty(pool: &SqlitePool, id: i64) -> Result<IsEmptyResponse, AppError> {
    let empty = repository::is_empty(pool, id).await?;
    Ok(IsEmptyResponse { empty })
}

pub async fn get_feature_settings(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<Vec<FeatureSetting>, AppError> {
    repository::get_feature_settings(pool, feature_id).await
}

pub async fn set_feature_setting(
    pool: &SqlitePool,
    feature_id: i64,
    key: &str,
    value: &str,
) -> Result<(), AppError> {
    repository::set_feature_setting(pool, feature_id, key, value).await
}

pub async fn get_feature_model_settings(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<FeatureModelSettings, AppError> {
    repository::get_feature_model_settings(pool, feature_id).await
}

pub async fn set_feature_model_setting(
    pool: &SqlitePool,
    feature_id: i64,
    model_type: &str,
    model: &str,
) -> Result<(), AppError> {
    repository::set_feature_model_setting(pool, feature_id, model_type, model).await
}

pub async fn get_feature_provider_settings(
    pool: &SqlitePool,
    feature_id: i64,
) -> Result<FeatureProviderSettings, AppError> {
    repository::get_feature_provider_settings(pool, feature_id).await
}

pub async fn set_feature_provider_setting(
    pool: &SqlitePool,
    feature_id: i64,
    provider_type: &str,
    provider: &str,
) -> Result<(), AppError> {
    repository::set_feature_provider_setting(pool, feature_id, provider_type, provider).await
}

pub async fn resolve_working_dir(
    pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
) -> Result<WorkingDirResponse, AppError> {
    let project_path: Option<String> = sqlx::query_scalar("SELECT path FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_optional(pool)
        .await?;
    let Some(project_path) = project_path else {
        return Ok(WorkingDirResponse { path: None });
    };
    let dir = crate::domain::git::feature_dir::resolve_feature_dir_in_project(
        pool,
        feature_id,
        &project_path,
    )
    .await?;
    Ok(WorkingDirResponse {
        path: Some(dir.cwd()?.to_owned()),
    })
}

/// Delete a feature.
pub async fn delete_feature(
    write_pool: &SqlitePool,
    _read_pool: &SqlitePool,
    id: i64,
) -> Result<(), AppError> {
    repository::delete_feature(write_pool, id).await
}

/// Resolve the working directory for a feature without requiring the caller to
/// know the `project_id`: its recorded checkout or its project directory.
pub async fn get_feature_cwd(pool: &SqlitePool, feature_id: i64) -> Result<String, AppError> {
    crate::domain::git::feature_dir::resolve_feature_dir(pool, feature_id)
        .await?
        .map(|dir| dir.cwd().map(str::to_owned))
        .transpose()?
        .ok_or_else(|| AppError::NotFound(format!("feature {feature_id} not found")))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool_with_features() -> (SqlitePool, i64, i64, i64) {
        let pool = crate::shared::test_db::migrated_pool().await;
        let project_id: i64 = sqlx::query_scalar(
            "INSERT INTO projects (name, path) VALUES ('p', '/tmp/p') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let first_id: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status) VALUES (?, 'one', 'active') RETURNING id",
        )
        .bind(project_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        let second_id: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status) VALUES (?, 'two', 'active') RETURNING id",
        )
        .bind(project_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        (pool, project_id, first_id, second_id)
    }

    #[tokio::test]
    async fn list_activity_combines_terminal_and_custom_action_counts() {
        let (pool, project_id, first_id, second_id) = pool_with_features().await;
        let terminal_counts = [(second_id, 2)].into_iter().collect();
        let custom_action_counts = [(first_id, 1)].into_iter().collect();

        let activity = list_activity(
            &pool,
            project_id,
            false,
            terminal_counts,
            custom_action_counts,
        )
        .await
        .unwrap();

        let first = activity
            .iter()
            .find(|item| item.feature_id == first_id)
            .unwrap();
        let second = activity
            .iter()
            .find(|item| item.feature_id == second_id)
            .unwrap();
        assert_eq!(first.shell_count, 1);
        assert_eq!(second.shell_count, 2);
    }

    #[tokio::test]
    async fn list_activity_omits_zero_count_rows_and_keeps_archived_with_shells() {
        let (pool, project_id, active_id, idle_id) = pool_with_features().await;
        let archived_id: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status) VALUES (?, 'arch', 'archived') RETURNING id",
        )
        .bind(project_id)
        .fetch_one(&pool)
        .await
        .unwrap();

        let empty = list_activity(&pool, project_id, true, HashMap::new(), HashMap::new())
            .await
            .unwrap();
        assert!(empty.is_empty());

        let terminal_counts = [(active_id, 1), (idle_id, 0), (archived_id, 3)]
            .into_iter()
            .collect();
        let with_archived = list_activity(&pool, project_id, true, terminal_counts, HashMap::new())
            .await
            .unwrap();
        let mut by_id: Vec<(i64, i64)> = with_archived
            .into_iter()
            .map(|a| (a.feature_id, a.shell_count))
            .collect();
        by_id.sort_unstable();
        assert_eq!(by_id, vec![(active_id, 1), (archived_id, 3)]);

        let active_only = list_activity(
            &pool,
            project_id,
            false,
            [(active_id, 1), (archived_id, 3)].into_iter().collect(),
            HashMap::new(),
        )
        .await
        .unwrap();
        assert_eq!(active_only.len(), 1);
        assert_eq!(active_only[0].feature_id, active_id);
    }
}
