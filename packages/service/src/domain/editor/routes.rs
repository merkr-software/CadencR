mod types;

use axum::extract::{Json, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::Router;
use tokio_util::sync::CancellationToken;

use super::path_resolve::{self, PathAccessScope};
use super::service;
use super::state::EditorState;
use super::tree_all;
use super::tree_count;
use super::{file_size, save};
use crate::domain::projects::service::{
    resolve_feature_editor_root, resolve_feature_editor_roots, EditorRoots,
};
use crate::error::AppError;

pub use super::path_resolve::PathOrigin;
pub use types::{
    ContentMatch, ContentSearchParams, ContentSearchResponse, FileMatchResult, FileSearchResponse,
    FileTreeEntry, ReadFileParams, ReadFileResponse, ResolveEditorPathResponse, SearchParams,
    TreeAllParams, TreeCountParams, TreeCountResponse, TreeParams, WriteFileRequest,
    WriteFileResponse,
};

fn revision_scope<'a>(
    root: &std::path::Path,
    requested: &str,
    canonical: &'a std::path::Path,
    scope: PathAccessScope,
) -> save::RevisionScope<'a> {
    if scope == PathAccessScope::User && root.join(requested) != canonical {
        save::RevisionScope::Target(canonical)
    } else {
        save::RevisionScope::Content
    }
}

pub(super) async fn resolve_read_roots(
    read_pool: &sqlx::SqlitePool,
    project_id: i64,
    feature_id: Option<i64>,
    scope: PathAccessScope,
) -> Result<EditorRoots, AppError> {
    resolve_feature_editor_roots(
        read_pool,
        project_id,
        feature_id,
        scope == PathAccessScope::User,
    )
    .await
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

#[utoipa::path(get, path = "/api/editor/read",
    params(ReadFileParams),
    responses((status = 200, body = ReadFileResponse)))]
pub async fn read_file_handler(
    State(state): State<EditorState>,
    scope: PathAccessScope,
    Query(params): Query<ReadFileParams>,
) -> Result<axum::Json<ReadFileResponse>, AppError> {
    let roots = resolve_read_roots(
        &state.read_pool,
        params.project_id,
        params.feature_id,
        scope,
    )
    .await?;
    let file_path = params.file_path;
    let allow_fallback = params.allow_fallback;

    let resp = tokio::task::spawn_blocking(move || -> Result<ReadFileResponse, AppError> {
        let resolved = path_resolve::resolve_for_read(&roots, &file_path, scope, allow_fallback)?;
        let resolved_path = path_resolve::public_resolved_path(&roots, &resolved.canonical, scope);
        if resolved.is_dir {
            return Err(AppError::coded(
                StatusCode::BAD_REQUEST,
                "EDITOR_PATH_IS_DIRECTORY",
                "Path is a directory",
            )
            .with_public_details(serde_json::json!({
                "resolved_path": resolved_path,
            })));
        }
        let content = service::read_text(&resolved.canonical, &resolved_path)?;
        let revision = revision_scope(&roots.editor_root, &file_path, &resolved.canonical, scope)
            .revision(crate::shared::file_digest::sha256_hex(content.as_bytes()));
        let line_count = content.lines().count() as u64;
        let large = file_size::is_large_file(content.len() as u64);

        Ok(ReadFileResponse {
            revision,
            content,
            line_count,
            large,
            resolved_path,
            origin: resolved.origin,
            readonly: resolved.readonly,
            remapped: resolved.remapped,
        })
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(resp))
}

#[utoipa::path(get, path = "/api/editor/resolve",
    params(ReadFileParams),
    responses((status = 200, body = ResolveEditorPathResponse)))]
pub async fn resolve_editor_path_handler(
    State(state): State<EditorState>,
    scope: PathAccessScope,
    Query(params): Query<ReadFileParams>,
) -> Result<axum::Json<ResolveEditorPathResponse>, AppError> {
    let roots = resolve_read_roots(
        &state.read_pool,
        params.project_id,
        params.feature_id,
        scope,
    )
    .await?;
    let file_path = params.file_path;
    let allow_fallback = params.allow_fallback;

    let resp =
        tokio::task::spawn_blocking(move || -> Result<ResolveEditorPathResponse, AppError> {
            let resolved =
                path_resolve::resolve_for_read(&roots, &file_path, scope, allow_fallback)?;
            let resolved_path =
                path_resolve::public_resolved_path(&roots, &resolved.canonical, scope);
            Ok(ResolveEditorPathResponse {
                resolved_path,
                is_dir: resolved.is_dir,
                origin: resolved.origin,
                readonly: resolved.readonly,
                remapped: resolved.remapped,
            })
        })
        .await
        .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(resp))
}

#[utoipa::path(post, path = "/api/editor/write",
    request_body = WriteFileRequest,
    responses((status = 200, body = WriteFileResponse),
        (status = 409, body = Object, description = "EDITOR_FILE_CONFLICT: changed or deleted. details.revision is the current revision, or missing.")))]
pub async fn write_file_handler(
    State(state): State<EditorState>,
    scope: PathAccessScope,
    Json(body): Json<WriteFileRequest>,
) -> Result<axum::Json<WriteFileResponse>, AppError> {
    let roots = resolve_feature_editor_roots(
        &state.read_pool,
        body.project_id,
        body.feature_id,
        scope == PathAccessScope::User,
    )
    .await?;
    let file_path = body.file_path;
    let content = body.content;

    let revision = tokio::task::spawn_blocking(move || {
        let path = path_resolve::resolve_for_revisioned_save(
            &roots,
            &file_path,
            scope,
            &body.expected_revision,
        )?;
        let revision_scope = revision_scope(&roots.editor_root, &file_path, &path, scope);
        save::write_file_no_follow(
            &path,
            content.as_bytes(),
            save::WriteMode::Save(&body.expected_revision, revision_scope),
        )
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(WriteFileResponse {
        success: true,
        revision,
    }))
}

#[utoipa::path(get, path = "/api/editor/tree",
    params(TreeParams),
    responses((status = 200, body = Vec<FileTreeEntry>)))]
pub async fn tree_handler(
    State(state): State<EditorState>,
    scope: PathAccessScope,
    Query(params): Query<TreeParams>,
) -> Result<axum::Json<Vec<FileTreeEntry>>, AppError> {
    let editor_root =
        resolve_feature_editor_root(&state.read_pool, params.project_id, params.feature_id).await?;
    let dir_path_param = params.dir_path;

    let entries = tokio::task::spawn_blocking(move || -> Result<Vec<FileTreeEntry>, AppError> {
        let resolved_dir = path_resolve::resolve_tree_dir(&editor_root, &dir_path_param, scope)?;
        let ignore_rules = crate::shared::ignore_watch::ignore_rules(&editor_root);

        let mut entries: Vec<FileTreeEntry> = Vec::new();

        let read_dir = std::fs::read_dir(&resolved_dir.canonical).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => AppError::NotFound("Directory not found".to_string()),
            std::io::ErrorKind::NotADirectory => {
                AppError::BadRequest("Path is not a directory".to_string())
            }
            std::io::ErrorKind::PermissionDenied => {
                AppError::BadRequest("Permission denied".to_string())
            }
            _ => AppError::internal(e.to_string()),
        })?;

        let logical_dir = if resolved_dir.logical_prefix.as_os_str().is_empty() {
            editor_root.clone()
        } else {
            editor_root.join(&resolved_dir.logical_prefix)
        };
        let prefix_str = if resolved_dir.logical_prefix.as_os_str().is_empty() {
            String::new()
        } else {
            let mut prefix = resolved_dir
                .logical_prefix
                .to_string_lossy()
                .replace('\\', "/");
            prefix.push('/');
            prefix
        };

        for entry in read_dir {
            let entry = entry.map_err(|e| AppError::internal(e.to_string()))?;
            let file_name = entry.file_name();
            let name = file_name.to_string_lossy().into_owned();

            let file_type = entry
                .file_type()
                .map_err(|e| AppError::internal(e.to_string()))?;
            let (is_dir, is_symlink) = service::classify_entry(Some(file_type), &entry.path());

            let relative = if prefix_str.is_empty() {
                name.clone()
            } else {
                format!("{prefix_str}{name}")
            };
            let logical_abs = logical_dir.join(&file_name);
            // Match Git's gitignore semantics (and `tree_all`): symlinks are
            // non-directory entries so trailing-slash rules (`local_only/`) do
            // not disagree between root and expanded tree queries.
            let is_gitignored = ignore_rules.is_ignored(&logical_abs, is_dir && !is_symlink);

            entries.push(FileTreeEntry {
                name,
                path: relative,
                is_dir,
                is_gitignored,
                is_symlink,
            });
        }

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(entries)
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(entries))
}

#[utoipa::path(get, path = "/api/editor/tree-all",
    params(TreeAllParams),
    responses((status = 200, body = Vec<FileTreeEntry>)))]
pub async fn tree_all_handler(
    State(state): State<EditorState>,
    Query(params): Query<TreeAllParams>,
) -> Result<axum::Json<Vec<FileTreeEntry>>, AppError> {
    let project_root =
        resolve_feature_editor_root(&state.read_pool, params.project_id, params.feature_id).await?;
    let exclude_gitignored = params.exclude_gitignored;

    let entries = tokio::task::spawn_blocking(move || {
        tree_all::build_entries(&project_root, exclude_gitignored)
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(entries))
}

#[utoipa::path(get, path = "/api/editor/tree-count",
    params(TreeCountParams),
    responses((status = 200, body = TreeCountResponse)))]
pub async fn tree_count_handler(
    State(state): State<EditorState>,
    Query(params): Query<TreeCountParams>,
) -> Result<axum::Json<TreeCountResponse>, AppError> {
    let project_root =
        resolve_feature_editor_root(&state.read_pool, params.project_id, params.feature_id).await?;
    let exclude_gitignored = params.exclude_gitignored;

    let count = tokio::task::spawn_blocking(move || {
        tree_count::count_entries(&project_root, exclude_gitignored)
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(TreeCountResponse { count }))
}

#[utoipa::path(get, path = "/api/editor/content-search",
    params(ContentSearchParams),
    responses((status = 200, body = ContentSearchResponse)))]
pub async fn content_search_handler(
    State(state): State<EditorState>,
    Query(params): Query<ContentSearchParams>,
) -> Result<axum::Json<ContentSearchResponse>, AppError> {
    let project_root =
        resolve_feature_editor_root(&state.read_pool, params.project_id, params.feature_id).await?;

    let token = CancellationToken::new();
    let _cancel_guard = token.clone().drop_guard();
    let resp = tokio::task::spawn_blocking(move || {
        service::content_search_cancellable(&project_root, &params, token)
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    Ok(axum::Json(resp))
}

#[utoipa::path(get, path = "/api/editor/search",
    params(SearchParams),
    responses(
        (status = 200, body = FileSearchResponse),
        (status = 409, description = "FILE_SEARCH_ROOT_UNREADABLE: the project folder is gone, not a folder, or not readable"),
    ))]
pub async fn search_handler(
    State(state): State<EditorState>,
    Query(params): Query<SearchParams>,
) -> Result<axum::Json<FileSearchResponse>, AppError> {
    let project_root =
        resolve_feature_editor_root(&state.read_pool, params.project_id, params.feature_id).await?;
    let query = params.query.unwrap_or_default();
    let include_dirs = params.include_dirs;

    let listing = tokio::task::spawn_blocking(move || {
        if query.is_empty() {
            service::recent_files(&project_root, 20, include_dirs)
        } else {
            service::fuzzy_search_files(&project_root, &query, 50, include_dirs)
        }
    })
    .await
    .map_err(|e| AppError::internal(format!("Blocking task failed: {e}")))??;

    let files = listing
        .matches
        .into_iter()
        .map(|m| FileMatchResult {
            path: m.path,
            positions: m.positions,
            is_dir: m.is_dir,
        })
        .collect();
    Ok(axum::Json(FileSearchResponse {
        files,
        skipped_entries: listing.skipped_entries,
        invalid_ignore_rules: listing.invalid_ignore_rules,
    }))
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

pub fn editor_router() -> Router<EditorState> {
    Router::new()
        .route("/api/editor/read", get(read_file_handler))
        .route("/api/editor/resolve", get(resolve_editor_path_handler))
        .route("/api/editor/write", post(write_file_handler))
        .route("/api/editor/tree", get(tree_handler))
        .route("/api/editor/tree-all", get(tree_all_handler))
        .route("/api/editor/tree-count", get(tree_count_handler))
        .route("/api/editor/search", get(search_handler))
        .route("/api/editor/content-search", get(content_search_handler))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_db::migrated_pool;
    use std::path::PathBuf;
    use tempfile::TempDir;

    async fn setup_worktree_state() -> (TempDir, EditorState, i64, i64, PathBuf, PathBuf) {
        use tokio::process::Command;

        let base = TempDir::new().unwrap();
        let base_canon = std::fs::canonicalize(base.path()).unwrap();
        let main_repo = base_canon.join("repo");
        let worktree = base_canon.join("wt");
        std::fs::create_dir_all(&main_repo).unwrap();
        std::fs::write(main_repo.join("README.md"), "root\n").unwrap();

        for args in [
            vec!["init", "-q"],
            vec!["config", "user.email", "t@example.com"],
            vec!["config", "user.name", "T"],
            vec!["config", "commit.gpgsign", "false"],
            vec!["add", "."],
            vec!["commit", "-q", "-m", "init"],
            vec![
                "worktree",
                "add",
                "-q",
                "-b",
                "feat",
                worktree.to_str().unwrap(),
            ],
        ] {
            let status = Command::new("git")
                .args(&args)
                .current_dir(&main_repo)
                .status()
                .await
                .unwrap();
            assert!(status.success(), "git {args:?} failed");
        }
        let worktree = std::fs::canonicalize(&worktree).unwrap();

        let pool = migrated_pool().await;
        let project_id: i64 =
            sqlx::query_scalar("INSERT INTO projects (name, path) VALUES ('demo', ?) RETURNING id")
                .bind(main_repo.to_string_lossy().as_ref())
                .fetch_one(&pool)
                .await
                .unwrap();
        let feature_id: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title, status) VALUES (?, 'feat', 'active') RETURNING id",
        )
        .bind(project_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO feature_settings (feature_id, key, value) VALUES (?, 'worktree_path', ?)",
        )
        .bind(feature_id)
        .bind(worktree.to_string_lossy().as_ref())
        .execute(&pool)
        .await
        .unwrap();

        (
            base,
            EditorState::new(pool),
            project_id,
            feature_id,
            main_repo,
            worktree,
        )
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn indirect_saves_stay_bound_to_the_file_that_was_read() {
        use std::fs;
        use std::os::unix::fs::symlink;

        let (_base, state, project_id, feature_id, main, worktree) = setup_worktree_state().await;
        let link = worktree.join("alias");
        let original = worktree.join("README.md");
        let copy = main.join("README.md");
        let read = |file_path: &str| {
            read_file_handler(
                State(state.clone()),
                PathAccessScope::User,
                Query(ReadFileParams {
                    project_id,
                    feature_id: Some(feature_id),
                    file_path: file_path.into(),
                    allow_fallback: false,
                }),
            )
        };
        let write = |scope, file_path: &str, expected_revision: String| {
            write_file_handler(
                State(state.clone()),
                scope,
                Json(WriteFileRequest {
                    project_id,
                    feature_id: Some(feature_id),
                    file_path: file_path.into(),
                    expected_revision,
                    content: "updated".into(),
                }),
            )
        };

        symlink(&original, &link).unwrap();
        let before = read("alias").await.unwrap().0;
        fs::remove_file(&link).unwrap();
        symlink(&copy, &link).unwrap();
        let after = read("alias").await.unwrap().0;
        assert_eq!(before.content, after.content);
        assert_ne!(before.revision, after.revision);
        let conflict = write(PathAccessScope::User, "alias", before.revision)
            .await
            .unwrap_err();
        assert_eq!(conflict.coded_error_or(""), "EDITOR_FILE_CONFLICT");
        let AppError::WithPublicDetails { details, .. } = conflict else {
            panic!("expected the new revision");
        };
        assert_eq!(details["revision"], after.revision);
        assert_eq!(fs::read_to_string(&copy).unwrap(), "root\n");
        assert_eq!(fs::read_to_string(&original).unwrap(), "root\n");

        fs::create_dir(worktree.join("src")).unwrap();
        let path = "src/../README.md";
        let opened = read(path).await.unwrap().0;
        assert!(!opened.readonly);
        assert!(write(
            PathAccessScope::PluginConfined,
            path,
            opened.revision.clone()
        )
        .await
        .is_err());
        assert!(
            write(PathAccessScope::User, "src/../new.md", "missing".into())
                .await
                .is_err()
        );
        assert!(!worktree.join("new.md").exists());
        let saved = write(PathAccessScope::User, path, opened.revision)
            .await
            .unwrap()
            .0;
        assert_eq!(saved.revision, read(path).await.unwrap().0.revision);
        assert_eq!(fs::read_to_string(original).unwrap(), "updated");
        assert_eq!(fs::read_to_string(copy).unwrap(), "root\n");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_write_resolve_and_tree_support_symlinks_and_external_files_while_confining_plugins(
    ) {
        let (_base, state, project_id, feature_id, main_repo, worktree) =
            setup_worktree_state().await;
        let local_only = main_repo.join("local_only");
        std::fs::create_dir_all(&local_only).unwrap();
        let note = local_only.join("notes.md");
        std::fs::write(&note, "hello world\n").unwrap();
        std::fs::write(worktree.join("bin.dat"), b"\x00\x01\x02").unwrap();
        std::fs::write(worktree.join("latin1.txt"), b"caf\xe9").unwrap();
        std::os::unix::fs::symlink(&local_only, worktree.join("local_only")).unwrap();
        std::os::unix::fs::symlink(main_repo.join("nope"), worktree.join("broken_link")).unwrap();

        // User can read through symlink AND by absolute main-repo path.
        let read_link = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "local_only/notes.md".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(read_link.content, "hello world\n");
        assert_eq!(read_link.origin, PathOrigin::MainRepository);
        assert_eq!(read_link.resolved_path, note.to_string_lossy());

        // Plugin stays confined and cannot escape via symlink or absolute path.
        assert!(read_file_handler(
            State(state.clone()),
            PathAccessScope::PluginConfined,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "local_only/notes.md".into(),
                allow_fallback: false,
            }),
        )
        .await
        .is_err());

        // Directory, binary, and non-UTF-8 files return stable coded errors.
        let dir_err = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "local_only".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(dir_err.coded_error_or(""), "EDITOR_PATH_IS_DIRECTORY");

        let bin_err = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "bin.dat".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(bin_err.coded_error_or(""), "EDITOR_BINARY_FILE");

        let utf8_err = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "latin1.txt".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(utf8_err.coded_error_or(""), "EDITOR_NON_UTF8_FILE");

        // User can save through symlink, updating canonical target while preserving symlink.
        let saved = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: read_link.revision.clone(),
                project_id,
                feature_id: Some(feature_id),
                file_path: "local_only/notes.md".into(),
                content: "updated\n".into(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(saved.success);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), "updated\n");
        assert!(worktree.join("local_only").is_symlink());

        // Plugin write stays confined in depth too.
        assert!(write_file_handler(
            State(state.clone()),
            PathAccessScope::PluginConfined,
            Json(WriteFileRequest {
                expected_revision: saved.revision,
                project_id,
                feature_id: Some(feature_id),
                file_path: "local_only/notes.md".into(),
                content: "hijacked\n".into(),
            }),
        )
        .await
        .is_err());

        // Tree listing expands symlinked folder with logical paths and survives broken symlinks.
        let root_entries = tree_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(TreeParams {
                project_id,
                feature_id: Some(feature_id),
                dir_path: ".".into(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(root_entries
            .iter()
            .any(|e| e.path == "local_only" && e.is_dir && e.is_symlink));
        assert!(root_entries
            .iter()
            .any(|e| e.path == "broken_link" && !e.is_dir && e.is_symlink));

        let child_entries = tree_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(TreeParams {
                project_id,
                feature_id: Some(feature_id),
                dir_path: "local_only".into(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(child_entries.len(), 1);
        assert_eq!(child_entries[0].path, "local_only/notes.md");

        assert!(tree_handler(
            State(state.clone()),
            PathAccessScope::PluginConfined,
            Query(TreeParams {
                project_id,
                feature_id: Some(feature_id),
                dir_path: "local_only".into(),
            }),
        )
        .await
        .is_err());

        // Resolve endpoint returns canonical path and directory flag.
        let resolved = resolve_editor_path_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: note.to_string_lossy().into_owned(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(resolved.resolved_path, note.to_string_lossy());
        assert_eq!(resolved.origin, PathOrigin::MainRepository);
        assert!(!resolved.is_dir);

        // Plugin reads inside the workspace receive a workspace-relative
        // `resolved_path` rather than the host's absolute path.
        let plugin_readme = read_file_handler(
            State(state.clone()),
            PathAccessScope::PluginConfined,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "README.md".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(plugin_readme.resolved_path, "README.md");
        assert!(!plugin_readme
            .resolved_path
            .contains(&worktree.to_string_lossy().to_string()));
        let plugin_bin_err = read_file_handler(
            State(state.clone()),
            PathAccessScope::PluginConfined,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "bin.dat".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(plugin_bin_err.coded_error_or(""), "EDITOR_BINARY_FILE");
        let plugin_bin_resp = axum::response::IntoResponse::into_response(plugin_bin_err);
        let plugin_bin_body = axum::body::to_bytes(plugin_bin_resp.into_body(), 1024)
            .await
            .unwrap();
        let plugin_bin_json: serde_json::Value = serde_json::from_slice(&plugin_bin_body).unwrap();
        assert_eq!(plugin_bin_json["details"]["resolved_path"], "bin.dat");

        // A missing relative worktree path returns 404 on normal reads
        // (`allow_fallback: false`), and resolves to the main repository only
        // when `allow_fallback: true` is requested explicitly.
        let main_only_dir = main_repo.join("main_only");
        std::fs::create_dir_all(&main_only_dir).unwrap();
        let main_only_file = main_only_dir.join("brief.md");
        std::fs::write(&main_only_file, "v1\n").unwrap();
        assert!(matches!(
            read_file_handler(
                State(state.clone()),
                PathAccessScope::User,
                Query(ReadFileParams {
                    project_id,
                    feature_id: Some(feature_id),
                    file_path: "main_only/brief.md".into(),
                    allow_fallback: false,
                }),
            )
            .await,
            Err(AppError::NotFound(_))
        ));
        let remapped_nav = resolve_editor_path_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "main_only/brief.md".into(),
                allow_fallback: true,
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(remapped_nav.remapped);
        assert_eq!(remapped_nav.origin, PathOrigin::MainRepository);
        assert_eq!(remapped_nav.resolved_path, main_only_file.to_string_lossy());
        // Once navigated to the canonical main-repo path, normal tab reads
        // (`allow_fallback: false`) succeed with `origin: MainRepository` and
        // saves update the main checkout explicitly.
        let opened_main_only = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: remapped_nav.resolved_path.clone(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(opened_main_only.origin, PathOrigin::MainRepository);
        assert!(!opened_main_only.remapped);
        let remapped_saved = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: opened_main_only.revision,
                project_id,
                feature_id: Some(feature_id),
                file_path: remapped_nav.resolved_path,
                content: "v2\n".into(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(remapped_saved.success);
        assert_eq!(std::fs::read_to_string(&main_only_file).unwrap(), "v2\n");

        // Deleting a tracked file in the worktree causes both tab refetches
        // (`allow_fallback: false` -> 404) and saves (`EDITOR_FILE_CONFLICT`)
        // to stay strictly on the worktree instead of falling back to main.
        let wt_readme = worktree.join("README.md");
        let opened_readme = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "README.md".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        std::fs::remove_file(&wt_readme).unwrap();
        assert!(matches!(
            read_file_handler(
                State(state.clone()),
                PathAccessScope::User,
                Query(ReadFileParams {
                    project_id,
                    feature_id: Some(feature_id),
                    file_path: "README.md".into(),
                    allow_fallback: false,
                }),
            )
            .await,
            Err(AppError::NotFound(_))
        ));
        let conflict_err = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: opened_readme.revision,
                project_id,
                feature_id: Some(feature_id),
                file_path: "README.md".into(),
                content: "must not land in main\n".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(conflict_err.coded_error_or(""), "EDITOR_FILE_CONFLICT");
        assert_eq!(
            std::fs::read_to_string(main_repo.join("README.md")).unwrap(),
            "root\n"
        );
        assert!(!wt_readme.exists());

        // When a feature's worktree has been removed, main-repo files open
        // read-only and refuse saves (both relative and absolute under main),
        // while existing writable external files remain editable.
        let ext_file = std::fs::canonicalize(_base.path())
            .unwrap()
            .join("external_note.md");
        std::fs::write(&ext_file, "ext-v1\n").unwrap();

        std::fs::remove_dir_all(&worktree).unwrap();
        let fallback_read = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: "README.md".into(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(fallback_read.content, "root\n");
        assert_eq!(fallback_read.origin, PathOrigin::MainRepository);
        assert!(fallback_read.remapped);
        assert!(fallback_read.readonly);

        let wt_rel_save_err = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: fallback_read.revision.clone(),
                project_id,
                feature_id: Some(feature_id),
                file_path: "README.md".into(),
                content: "must not write main\n".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(wt_rel_save_err.coded_error_or(""), "WORKTREE_UNAVAILABLE");

        let wt_new_rel_err = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: "missing".into(),
                project_id,
                feature_id: Some(feature_id),
                file_path: "should-not-exist.ts".into(),
                content: "nope\n".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(wt_new_rel_err.coded_error_or(""), "WORKTREE_UNAVAILABLE");
        assert!(!main_repo.join("should-not-exist.ts").exists());

        let wt_abs_main_err = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: fallback_read.revision,
                project_id,
                feature_id: Some(feature_id),
                file_path: main_repo.join("README.md").to_string_lossy().into_owned(),
                content: "must not write main abs\n".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(wt_abs_main_err.coded_error_or(""), "WORKTREE_UNAVAILABLE");
        assert_eq!(
            std::fs::read_to_string(main_repo.join("README.md")).unwrap(),
            "root\n"
        );

        let ext_read = read_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Query(ReadFileParams {
                project_id,
                feature_id: Some(feature_id),
                file_path: ext_file.to_string_lossy().into_owned(),
                allow_fallback: false,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(ext_read.origin, PathOrigin::External);
        assert!(!ext_read.remapped);
        assert!(!ext_read.readonly);

        let ext_saved = write_file_handler(
            State(state.clone()),
            PathAccessScope::User,
            Json(WriteFileRequest {
                expected_revision: ext_read.revision,
                project_id,
                feature_id: Some(feature_id),
                file_path: ext_file.to_string_lossy().into_owned(),
                content: "ext-v2\n".into(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(ext_saved.success);
        assert_eq!(std::fs::read_to_string(&ext_file).unwrap(), "ext-v2\n");

        // Plugins stay blocked when the worktree is gone.
        let plugin_wt_err = write_file_handler(
            State(state),
            PathAccessScope::PluginConfined,
            Json(WriteFileRequest {
                expected_revision: "missing".into(),
                project_id,
                feature_id: Some(feature_id),
                file_path: "plugin.ts".into(),
                content: "nope\n".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(plugin_wt_err.coded_error_or(""), "WORKTREE_UNAVAILABLE");
    }
}
