use std::path::PathBuf;

use super::models::{Project, ProjectAuthoringTarget, ProjectSetting};
use super::repository;
use crate::domain::settings_store::paths::settings_file_key;
use crate::error::AppError;
use crate::shared::slug::slugify;
use sqlx::SqlitePool;

pub async fn list_projects(pool: &SqlitePool) -> Result<Vec<Project>, AppError> {
    repository::list_projects(pool).await
}

/// `AppError::NotFound` unless project `project_id` exists. Generic over the
/// executor so a caller can check inside its own transaction.
pub async fn ensure_project_exists<'e, E>(executor: E, project_id: i64) -> Result<(), AppError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)")
        .bind(project_id)
        .fetch_one(executor)
        .await?;
    if exists {
        Ok(())
    } else {
        Err(AppError::NotFound(format!(
            "project {project_id} not found"
        )))
    }
}

/// Canonical on-disk roots for a feature's editor session.
///
/// When a feature runs in a linked worktree, `editor_root` is the worktree root
/// while `project_root` stays the main repository root (otherwise they match).
#[derive(Debug, Clone)]
pub struct EditorRoots {
    pub editor_root: PathBuf,
    pub project_root: PathBuf,
    pub project_name: String,
    /// True when the feature's recorded worktree is gone on disk and read-only
    /// lookup fell back to `project_root`.
    pub worktree_unavailable: bool,
}

async fn canonicalize_project_root(project_id: i64, path: &str) -> Result<PathBuf, AppError> {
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
        crate::domain::features::service::ensure_belongs_to_project(pool, fid, project_id).await?;
    }

    let project_root = resolve_project_root(pool, project_id).await?;
    resolve_editor_root_for_project(pool, project_root, feature_id).await
}

/// Resolve both the feature's active editor root and its owning main project
/// root + project name, so editor operations can support symlinks,
/// worktree-to-main-repo fallbacks, and deleted-worktree remapping.
///
/// When `fallback_if_worktree_gone` is true (user-initiated reads/resolves), a
/// feature whose linked worktree has already been deleted falls back to the
/// main repository root with `worktree_unavailable = true`.
pub async fn resolve_feature_editor_roots(
    pool: &SqlitePool,
    project_id: i64,
    feature_id: Option<i64>,
    fallback_if_worktree_gone: bool,
) -> Result<EditorRoots, AppError> {
    let (project_name, path) = if let Some(fid) = feature_id {
        let row: Option<(i64, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT f.project_id, p.name, p.path \
             FROM features f \
             LEFT JOIN projects p ON p.id = f.project_id \
             WHERE f.id = ?",
        )
        .bind(fid)
        .fetch_optional(pool)
        .await?;
        let Some((owner_project_id, name, path)) = row else {
            return Err(AppError::NotFound(format!("feature {fid} not found")));
        };
        if owner_project_id != project_id {
            return Err(AppError::BadRequest(format!(
                "feature {fid} does not belong to project {project_id}"
            )));
        }
        match (name, path) {
            (Some(name), Some(path)) => (name, path),
            _ => {
                return Err(AppError::NotFound(format!(
                    "project {project_id} not found"
                )))
            }
        }
    } else {
        let row: Option<(String, String)> =
            sqlx::query_as("SELECT name, path FROM projects WHERE id = ?")
                .bind(project_id)
                .fetch_optional(pool)
                .await?;
        row.ok_or_else(|| AppError::NotFound(format!("project {project_id} not found")))?
    };

    let project_root = canonicalize_project_root(project_id, &path).await?;
    let (editor_root, worktree_unavailable) =
        match resolve_editor_root_for_project(pool, project_root.clone(), feature_id).await {
            Ok(root) => (root, false),
            Err(err)
                if fallback_if_worktree_gone
                    && crate::domain::git::feature_dir::is_worktree_unavailable(&err) =>
            {
                (project_root.clone(), true)
            }
            Err(err) => return Err(err),
        };
    Ok(EditorRoots {
        editor_root,
        project_root,
        project_name,
        worktree_unavailable,
    })
}

async fn resolve_editor_root_for_project(
    pool: &SqlitePool,
    project_root: PathBuf,
    feature_id: Option<i64>,
) -> Result<PathBuf, AppError> {
    if let Some(fid) = feature_id {
        let dir = crate::domain::git::feature_dir::resolve_feature_dir_in_project(
            pool,
            fid,
            &project_root.to_string_lossy(),
        )
        .await?;
        let cwd = dir.cwd()?;
        if dir.linked_root().is_some() {
            return tokio::fs::canonicalize(cwd).await.map_err(|e| {
                AppError::BadRequest(format!("cannot resolve feature {fid} worktree root: {e}"))
            });
        }
    }
    Ok(project_root)
}

/// Held while a project row is inserted, and while a name is chosen for one: a
/// name `create_project_with_free_name` found free is still free when its
/// row lands.
static REGISTRATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn create_project(
    pool: &SqlitePool,
    name: &str,
    path: &str,
) -> Result<Project, AppError> {
    let registration = REGISTRATION.lock().await;
    let project = insert_project(pool, name, path).await?;
    drop(registration);
    with_origin(pool, project).await
}

/// Create the project at `path` under the first of `names` whose settings
/// file no other project uses (projects sharing a name share settings), in
/// one step with that choice. Names compare as their settings files do, and
/// ignoring ASCII case: a default macOS disk holds `Tool.json` and
/// `tool.json` as one file.
pub async fn create_project_with_free_name(
    pool: &SqlitePool,
    names: &[String],
    path: &str,
) -> Result<Project, AppError> {
    let registration = REGISTRATION.lock().await;
    let existing: Vec<String> = sqlx::query_scalar("SELECT name FROM projects")
        .fetch_all(pool)
        .await?;
    let taken: std::collections::HashSet<String> = existing
        .iter()
        .map(|name| settings_file_key(name))
        .collect();
    let name = names
        .iter()
        .find(|name| !taken.contains(&settings_file_key(name.trim())))
        .ok_or_else(|| AppError::internal("every candidate project name is taken"))?;
    let project = insert_project(pool, name, path).await?;
    drop(registration);
    with_origin(pool, project).await
}

/// Insert the row; the caller holds `REGISTRATION` and reads the origin
/// (`with_origin`) once it lets go, so a slow git does not hold every other
/// registration.
async fn insert_project(pool: &SqlitePool, name: &str, path: &str) -> Result<Project, AppError> {
    let (clean_name, canonical_path) = validate_new_project(name, path)?;
    let project = repository::create_project(pool, &clean_name, &canonical_path).await?;
    crate::domain::telemetry::product(crate::domain::telemetry::models::ProductEvent::ProjectAdded);
    Ok(project)
}

async fn with_origin(pool: &SqlitePool, project: Project) -> Result<Project, AppError> {
    // The project exists either way; an origin git could not read now is read
    // again by the startup pass and by any lookup that misses
    // (`origin::find_by_origin`), so it only delays the identity.
    if let Err(error) = super::origin::refresh_project(pool, project.id, &project.path).await {
        tracing::warn!(
            project_id = project.id,
            "could not read the new project's origin: {error}"
        );
        return Ok(project);
    }
    repository::get_project(pool, project.id).await
}

/// Create a first-class user project that owns one locally-authored plugin.
///
/// This is intentionally separate from the public ordinary-project API so a
/// caller cannot forge authoring provenance in `CreateProjectRequest`.
#[bon::builder]
pub async fn create_author_project(
    pool: &SqlitePool,
    name: &str,
    path: &str,
    authoring_target: ProjectAuthoringTarget,
    plugin_id: &str,
) -> Result<Project, AppError> {
    let (clean_name, canonical_path) = validate_new_project(name, path)?;
    validate_plugin_id(authoring_target, plugin_id)?;
    repository::create_author_project()
        .pool(pool)
        .name(&clean_name)
        .path(&canonical_path)
        .authoring_target(authoring_target)
        .plugin_id(plugin_id)
        .call()
        .await
}

/// A plugin id in the target's own grammar. Tab ids are URL host labels
/// (inner `--` allowed, up to 64 bytes), which a slug round-trip would refuse;
/// theme and provider ids are stable slugs.
fn validate_plugin_id(target: ProjectAuthoringTarget, plugin_id: &str) -> Result<(), AppError> {
    let valid = match target {
        ProjectAuthoringTarget::Tab => cadencr_plugin_core::tab::is_valid_tab_id(plugin_id),
        ProjectAuthoringTarget::Plugin => {
            cadencr_plugin_core::plugin::is_valid_plugin_id(plugin_id)
        }
        ProjectAuthoringTarget::Theme | ProjectAuthoringTarget::Provider => {
            !plugin_id.is_empty() && slugify(plugin_id) == plugin_id
        }
    };
    if valid {
        Ok(())
    } else {
        Err(AppError::BadRequest(
            "plugin id must be a stable slug".into(),
        ))
    }
}

/// Reject names with path-y shapes (`..`, `/`, leading `.`) and canonicalize
/// the on-disk path, confirming it is an existing directory. Returns the
/// trimmed name + canonical path string to persist.
fn validate_new_project(name: &str, path: &str) -> Result<(String, String), AppError> {
    let trimmed = validate_project_name(name)?;
    let canonical = std::fs::canonicalize(path)
        .map_err(|e| AppError::BadRequest(format!("invalid project path: {e}")))?;
    let meta = std::fs::metadata(&canonical)
        .map_err(|e| AppError::BadRequest(format!("cannot stat project path: {e}")))?;
    if !meta.is_dir() {
        return Err(AppError::BadRequest(
            "project path must be an existing directory".into(),
        ));
    }

    Ok((trimmed, canonical.to_string_lossy().into_owned()))
}

/// A project name, trimmed, in the shape the worktree layer can place on
/// disk: worktrees live under a folder named after the project.
pub(crate) fn validate_project_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "project name must not be empty".into(),
        ));
    }
    if trimmed.starts_with('.') {
        return Err(AppError::BadRequest(
            "project name must not start with '.'".into(),
        ));
    }
    if trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('\0')
    {
        return Err(AppError::BadRequest(
            "project name must not contain path separators or '..'".into(),
        ));
    }
    // Slug must round-trip: ensures the name is something the worktree layer
    // can safely place on disk without further escaping.
    if slugify(trimmed).is_empty() {
        return Err(AppError::BadRequest(
            "project name must contain alphanumeric characters".into(),
        ));
    }
    Ok(trimmed.to_string())
}

pub async fn delete_project(pool: &SqlitePool, id: i64) -> Result<Vec<i64>, AppError> {
    repository::delete_project(pool, id).await
}

pub async fn get_project_settings(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<Vec<ProjectSetting>, AppError> {
    repository::get_project_settings(pool, project_id).await
}

pub async fn set_project_setting(
    pool: &SqlitePool,
    project_id: i64,
    key: &str,
    value: &str,
) -> Result<(), AppError> {
    repository::set_project_setting(pool, project_id, key, value).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_db::migrated_pool;

    #[tokio::test]
    async fn creates_tagged_author_project_as_ordinary_user_project() {
        let pool = migrated_pool().await;
        let directory = tempfile::tempdir().unwrap();
        let project = create_author_project()
            .pool(&pool)
            .name("Provider: Acme")
            .path(directory.path().to_str().unwrap())
            .authoring_target(ProjectAuthoringTarget::Provider)
            .plugin_id("acme-provider")
            .call()
            .await
            .unwrap();

        assert_eq!(
            project.authoring_target,
            Some(ProjectAuthoringTarget::Provider)
        );
        assert_eq!(project.plugin_id.as_deref(), Some("acme-provider"));
        let kind: String = sqlx::query_scalar("SELECT kind FROM projects WHERE id = ?")
            .bind(project.id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(kind, "user");
        let listed = list_projects(&pool).await.unwrap();
        assert_eq!(listed[0].authoring_target, project.authoring_target);
        assert_eq!(listed[0].plugin_id, project.plugin_id);
    }

    #[tokio::test]
    async fn rejects_invalid_or_conflicting_authoring_identity() {
        let pool = migrated_pool().await;
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let invalid = create_author_project()
            .pool(&pool)
            .name("Invalid")
            .path(first.path().to_str().unwrap())
            .authoring_target(ProjectAuthoringTarget::Theme)
            .plugin_id("Not Stable")
            .call()
            .await;
        assert!(matches!(invalid, Err(AppError::BadRequest(_))));

        create_author_project()
            .pool(&pool)
            .name("Theme: Acme")
            .path(first.path().to_str().unwrap())
            .authoring_target(ProjectAuthoringTarget::Theme)
            .plugin_id("acme")
            .call()
            .await
            .unwrap();
        let duplicate = create_author_project()
            .pool(&pool)
            .name("Theme: Acme Again")
            .path(second.path().to_str().unwrap())
            .authoring_target(ProjectAuthoringTarget::Theme)
            .plugin_id("acme")
            .call()
            .await;
        assert!(duplicate.is_err());
    }

    #[tokio::test]
    async fn accepts_numeric_leading_theme_slug() {
        let pool = migrated_pool().await;
        let directory = tempfile::tempdir().unwrap();
        let project = create_author_project()
            .pool(&pool)
            .name("Theme: 2026")
            .path(directory.path().to_str().unwrap())
            .authoring_target(ProjectAuthoringTarget::Theme)
            .plugin_id("2026-theme")
            .call()
            .await
            .unwrap();
        assert_eq!(project.plugin_id.as_deref(), Some("2026-theme"));
    }

    #[test]
    fn plugin_ids_follow_their_targets_grammar() {
        let long = format!("{}-2", "a".repeat(50));
        for tab_id in ["a--b", long.as_str(), &"a".repeat(64)] {
            assert!(validate_plugin_id(ProjectAuthoringTarget::Tab, tab_id).is_ok());
        }
        for bad in ["", "A", "-a", &"a".repeat(65)] {
            assert!(validate_plugin_id(ProjectAuthoringTarget::Tab, bad).is_err());
        }
        for target in [
            ProjectAuthoringTarget::Theme,
            ProjectAuthoringTarget::Provider,
        ] {
            assert!(validate_plugin_id(target, "a--b").is_err());
            assert!(validate_plugin_id(target, "acme-2").is_ok());
        }
    }

    #[tokio::test]
    async fn ensure_project_exists_reports_not_found() {
        let pool = migrated_pool().await;
        assert!(matches!(
            ensure_project_exists(&pool, 404).await,
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn validate_rejects_parent_dir_name() {
        let err = validate_new_project("../evil", "/").unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[test]
    fn validate_rejects_slash_in_name() {
        let err = validate_new_project("a/b", "/").unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[test]
    fn validate_rejects_leading_dot() {
        let err = validate_new_project(".hidden", "/").unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[test]
    fn validate_rejects_empty_name() {
        let err = validate_new_project("   ", "/").unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[test]
    fn validate_rejects_non_alphanumeric_name() {
        let err = validate_new_project("!!!", "/").unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[test]
    fn validate_rejects_missing_path() {
        let err = validate_new_project("ok", "/nonexistent/xxx/yyy").unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
    }

    #[test]
    fn validate_rejects_file_path() {
        let dir = std::env::temp_dir();
        let file = dir.join("cadencr-project-validate-test-file");
        std::fs::write(&file, b"x").unwrap();
        let err = validate_new_project("ok", file.to_str().unwrap()).unwrap_err();
        assert!(matches!(err, AppError::BadRequest(_)), "{err:?}");
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn validate_canonicalizes_dir() {
        let dir = std::env::temp_dir();
        let (name, canonical) = validate_new_project("  okay  ", dir.to_str().unwrap()).unwrap();
        assert_eq!(name, "okay");
        assert!(!canonical.is_empty());
        let canonical_tmp = std::fs::canonicalize(&dir).unwrap();
        assert_eq!(canonical, canonical_tmp.to_string_lossy().into_owned());
    }

    #[tokio::test]
    async fn editor_root_rejects_cross_project_feature_ids() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE projects (id INTEGER PRIMARY KEY, path TEXT NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (
                feature_id INTEGER NOT NULL,
                key TEXT NOT NULL,
                value TEXT,
                PRIMARY KEY (feature_id, key)
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        sqlx::query("INSERT INTO projects (id, path) VALUES (1, ?), (2, ?)")
            .bind(first.path().to_string_lossy().as_ref())
            .bind(second.path().to_string_lossy().as_ref())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id) VALUES (7, 1)")
            .execute(&pool)
            .await
            .unwrap();

        assert!(resolve_feature_editor_root(&pool, 1, Some(7)).await.is_ok());
        assert!(matches!(
            resolve_feature_editor_root(&pool, 2, Some(7)).await,
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            resolve_feature_editor_root(&pool, 1, Some(99)).await,
            Err(AppError::NotFound(_))
        ));
    }
}
