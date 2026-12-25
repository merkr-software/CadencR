mod bundle;
mod files;
mod git;

use axum::http::StatusCode;
use sqlx::SqlitePool;
use std::path::PathBuf;

use super::models::{
    ProjectAuthoringTarget, PublicationCheckStatus as Status, PublicationPreparationStatus,
    PublicationReadinessCheck as Check, PublicationReadinessResponse,
};
use crate::domain::agents::providers::installed::descriptor::ACP_BINARY_TARGETS;
use crate::domain::agents::providers::installed::descriptors_dir;
use crate::error::AppError;

const UNSUPPORTED: &str = "PUBLICATION_UNSUPPORTED_PROJECT";

pub async fn inspect(
    pool: &SqlitePool,
    project_id: i64,
) -> Result<PublicationReadinessResponse, AppError> {
    let (root, plugin_id, target) = author_project(pool, project_id).await?;
    let theme = target == ProjectAuthoringTarget::Theme;
    let tab = target == ProjectAuthoringTarget::Tab;
    let bundle = target == ProjectAuthoringTarget::Plugin;
    // Resolve before spawn_blocking: test settings directories are thread-local.
    let descriptor_dir = descriptors_dir();
    let files_root = root.clone();
    let files_plugin_id = plugin_id.clone();
    let mut checks = tokio::task::spawn_blocking(move || match target {
        ProjectAuthoringTarget::Tab => tab_checks(&files_root),
        ProjectAuthoringTarget::Theme => theme_checks(&files_root),
        ProjectAuthoringTarget::Plugin => bundle::checks(&files_root),
        ProjectAuthoringTarget::Provider => {
            files::checks(&files_root, &files_plugin_id, &descriptor_dir)
        }
    })
    .await
    .map_err(|error| AppError::internal(format!("publication inspection task failed: {error}")))?;
    checks.extend(git::checks(&root).await);
    let blocked = checks.iter().any(|check| check.status == Status::Fail);
    let local_preparation = if blocked {
        PublicationPreparationStatus::Blocked
    } else {
        PublicationPreparationStatus::Prepared
    };
    let summary = if bundle && blocked {
        "At least one part is not ready. Build it and fix what is listed; the plugin is released as a whole."
    } else if bundle {
        "Every part passes its local checks. This is not publication approval: pack and submit the plugin with the cadencr command line."
    } else if tab {
        "Custom tab publication requires a validated manifest, compiled web output, source release, and registry verification. Local checks do not publish anything."
    } else if theme && blocked {
        "Local theme preparation has blocking issues. Strict declarative document and raster validation, source-release, maintainer, and registry verification are required."
    } else if theme {
        "No blocking local issues found. This is not publication approval: closed declarative packaging, source-release, maintainer, and registry verification remain."
    } else if blocked {
        "Local package preparation has blocking issues. Passing these checks still requires packaging, connector conformance, source-release, maintainer, and registry verification."
    } else {
        "No blocking local issues found. This is not release or publication approval: packaging, connector conformance, source-release, maintainer, and registry verification remain."
    };
    Ok(PublicationReadinessResponse {
        project_id,
        plugin_id,
        local_preparation,
        summary: summary.into(),
        checks,
        supported_package_targets: if theme || tab || bundle {
            Vec::new()
        } else {
            ACP_BINARY_TARGETS
                .iter()
                .map(|target| (*target).to_owned())
                .collect()
        },
    })
}

pub(super) async fn author_project(
    pool: &SqlitePool,
    id: i64,
) -> Result<(PathBuf, String, ProjectAuthoringTarget), AppError> {
    let row: Option<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT path, authoring_target, plugin_id FROM projects WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await?;
    let (path, target, plugin_id) =
        row.ok_or_else(|| AppError::NotFound(format!("project {id} not found")))?;
    let target = target
        .as_deref()
        .and_then(|value| ProjectAuthoringTarget::try_from(value).ok())
        .ok_or_else(|| {
            AppError::coded(
                StatusCode::BAD_REQUEST,
                UNSUPPORTED,
                "publication readiness is supported for authored provider, theme, custom tab or plugin projects",
            )
        })?;
    let plugin_id = plugin_id.filter(|value| !value.is_empty()).ok_or_else(|| {
        AppError::coded(
            StatusCode::BAD_REQUEST,
            UNSUPPORTED,
            "authored project is missing its stable plugin id",
        )
    })?;
    let root = tokio::fs::canonicalize(path).await.map_err(|error| {
        AppError::BadRequest(format!("cannot resolve project {id} root: {error}"))
    })?;
    Ok((root, plugin_id, target))
}

#[cfg(test)]
pub(super) async fn provider_project(
    pool: &SqlitePool,
    id: i64,
) -> Result<(PathBuf, String), AppError> {
    let (root, id, target) = author_project(pool, id).await?;
    if target != ProjectAuthoringTarget::Provider {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            UNSUPPORTED,
            "not a provider project",
        ));
    }
    Ok((root, id))
}

fn tab_checks(root: &std::path::Path) -> Vec<Check> {
    const ID: &str = "tab-build";
    const LABEL: &str = "Compiled custom tab";
    match cadencr_registry_core::snapshot_tab_folder(root) {
        Ok(_) => vec![pass(
            ID,
            LABEL,
            "Manifest and compiled web files are ready for packaging.",
        )],
        Err(error) => vec![fail(ID, LABEL, &error.to_string())],
    }
}

fn theme_checks(root: &std::path::Path) -> Vec<Check> {
    match cadencr_plugin_core::theme::validate_theme_folder(root) {
        Ok(_) => vec![pass(
            "theme-document",
            "Declarative theme",
            "Strict document, contrast, and declared raster assets are valid.",
        )],
        Err(issues) => vec![fail(
            "theme-document",
            "Declarative theme",
            &issues
                .iter()
                .map(cadencr_plugin_core::theme::ThemeIssue::describe)
                .collect::<Vec<_>>()
                .join("; "),
        )],
    }
}

fn pass(id: &str, label: &str, detail: &str) -> Check {
    check(id, label, Status::Pass, detail)
}
fn warning(id: &str, label: &str, detail: &str) -> Check {
    check(id, label, Status::Warning, detail)
}
fn fail(id: &str, label: &str, detail: &str) -> Check {
    check(id, label, Status::Fail, detail)
}
fn check(id: &str, label: &str, status: Status, detail: &str) -> Check {
    Check {
        id: id.into(),
        label: label.into(),
        status,
        detail: detail.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::{inspect, provider_project};
    use crate::domain::agents::providers::installed::descriptors_dir;
    use crate::domain::projects::models::{
        ProjectAuthoringTarget, PublicationCheckStatus as Status, PublicationPreparationStatus,
    };
    use crate::error::AppError;
    use sqlx::SqlitePool;
    use std::path::Path;
    use std::process::Command;

    async fn pool() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE projects (id INTEGER PRIMARY KEY, path TEXT NOT NULL, authoring_target TEXT, plugin_id TEXT)").execute(&pool).await.unwrap();
        pool
    }

    #[tokio::test]
    async fn theme_projects_use_strict_declarative_checks_without_platforms() {
        use cadencr_plugin_core::theme::{schema, tokens};
        let pool = pool().await;
        let root = tempfile::tempdir().unwrap();
        sqlx::query("INSERT INTO projects VALUES (8, ?, 'theme', 'acme-theme')")
            .bind(root.path().to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        let response = inspect(&pool, 8).await.unwrap();
        assert!(response.supported_package_targets.is_empty());
        assert_eq!(
            response.local_preparation,
            PublicationPreparationStatus::Blocked
        );
        let mut vars = serde_json::Map::new();
        for token in tokens::REQUIRED_TOKENS {
            vars.insert((*token).into(), serde_json::json!("#000000"));
        }
        for pair in tokens::CONTRAST_PAIRS {
            vars.insert(pair.foreground.into(), serde_json::json!("#ffffff"));
        }
        let schema: serde_json::Value = serde_json::from_str(&schema::render()).unwrap();
        let xterm = schema["properties"]["xterm"]["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(|key| (key.clone(), serde_json::json!("#ffffff")))
            .collect::<serde_json::Map<_, _>>();
        std::fs::write(
            root.path().join("theme.json"),
            serde_json::json!({"label":"Theme","appearance":"dark","cssVars":vars,"xterm":xterm})
                .to_string(),
        )
        .unwrap();
        let checks = super::theme_checks(root.path());
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0].status, Status::Pass);
        assert_eq!(
            super::author_project(&pool, 8).await.unwrap().2,
            ProjectAuthoringTarget::Theme
        );
    }

    #[tokio::test]
    async fn project_gate_rejects_unknown_ordinary_theme_and_missing_identity() {
        let pool = pool().await;
        let root = tempfile::tempdir().unwrap();
        for (id, target, plugin) in [
            (1, None, None),
            (2, Some("theme"), Some("x")),
            (3, Some("provider"), None),
        ] {
            sqlx::query("INSERT INTO projects VALUES (?, ?, ?, ?)")
                .bind(id)
                .bind(root.path().to_str().unwrap())
                .bind(target)
                .bind(plugin)
                .execute(&pool)
                .await
                .unwrap();
        }
        assert!(matches!(
            provider_project(&pool, 99).await,
            Err(AppError::NotFound(_))
        ));
        for id in 1..=3 {
            assert!(matches!(
                provider_project(&pool, id).await,
                Err(AppError::Coded {
                    code: "PUBLICATION_UNSUPPORTED_PROJECT",
                    ..
                })
            ));
        }
    }

    #[tokio::test]
    async fn inspect_is_read_only_and_warning_only_results_are_prepared() {
        let pool = pool().await;
        let root_dir = tempfile::tempdir().unwrap();
        let root = root_dir.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("bin")).unwrap();
        let executable = root.join(if cfg!(windows) {
            "bin/provider.exe"
        } else {
            "bin/provider"
        });
        std::fs::write(&executable, "provider sentinel").unwrap();
        make_executable(&executable);
        std::fs::write(root.join(".cadencr-provider-workspace"), "acme\n").unwrap();
        for asset in ["README.md", "LICENSE", "icon.svg"] {
            std::fs::write(root.join(asset), "asset").unwrap();
        }
        run_git(&root, &["init", "-q"]);
        run_git(&root, &["add", "."]);
        run_git(
            &root,
            &[
                "-c",
                "commit.gpgSign=false",
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-qm",
                "initial",
            ],
        );

        let descriptor_dir = descriptors_dir();
        std::fs::create_dir_all(&descriptor_dir).unwrap();
        let descriptor_path = descriptor_dir.join("acme.json");
        let descriptor = serde_json::json!({
            "schema_version": 1,
            "agent": { "id": "acme", "name": "Acme", "version": "1.0.0", "description": "ACP" },
            "installation": { "executable": { "command": executable } }
        });
        std::fs::write(&descriptor_path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        sqlx::query("INSERT INTO projects VALUES (7, ?, 'provider', 'acme')")
            .bind(root.to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();

        let before_descriptor = std::fs::read(&descriptor_path).unwrap();
        let before_head = git_output(&root, &["rev-parse", "HEAD"]);
        let response = inspect(&pool, 7).await.unwrap();
        assert_eq!(
            response.local_preparation,
            PublicationPreparationStatus::Prepared
        );
        assert!(response
            .summary
            .starts_with("No blocking local issues found"));
        assert!(response
            .checks
            .iter()
            .any(|check| check.status == Status::Warning));
        assert_eq!(std::fs::read(&descriptor_path).unwrap(), before_descriptor);
        assert_eq!(git_output(&root, &["rev-parse", "HEAD"]), before_head);
        assert!(git_output(&root, &["status", "--porcelain"]).is_empty());
        assert_eq!(
            std::fs::read_to_string(&executable).unwrap(),
            "provider sentinel"
        );
    }

    #[tokio::test]
    async fn custom_tab_author_projects_require_a_built_entry_without_platforms() {
        let pool = pool().await;
        let root = tempfile::tempdir().unwrap();
        sqlx::query("INSERT INTO projects VALUES (9, ?, 'tab', 'graph')")
            .bind(root.path().to_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        std::fs::write(root.path().join("tab.json"),r#"{"schema_version":1,"kind":"tab","id":"graph","name":"Graph","version":"1.0.0","api_version":1,"entry":"dist/index.html"}"#).unwrap();
        let before = inspect(&pool, 9).await.unwrap();
        assert!(before.supported_package_targets.is_empty());
        assert!(before
            .checks
            .iter()
            .any(|check| check.id == "tab-build" && check.status == Status::Fail));
        std::fs::create_dir(root.path().join("dist")).unwrap();
        std::fs::write(root.path().join("dist/index.html"), "<html></html>").unwrap();
        let after = inspect(&pool, 9).await.unwrap();
        assert!(after
            .checks
            .iter()
            .any(|check| check.id == "tab-build" && check.status == Status::Pass));
    }

    #[cfg(unix)]
    fn make_executable(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = std::fs::metadata(path).unwrap().permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(path, permissions).unwrap();
    }
    #[cfg(not(unix))]
    fn make_executable(_path: &Path) {}

    fn run_git(root: &Path, args: &[&str]) {
        assert!(Command::new("git")
            .args(args)
            .current_dir(root)
            .status()
            .unwrap()
            .success());
    }
    fn git_output(root: &Path, args: &[&str]) -> Vec<u8> {
        let output = Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .unwrap();
        assert!(output.status.success());
        output.stdout
    }
}
