//! A project's git origin: read from its folder, stored on `projects`, and
//! looked up by identity (`GET /api/projects/by-origin`, the clone endpoint).
//!
//! The columns are filled when a project is created and by one background
//! pass after startup, which also catches a remote changed since the last
//! run. A lookup re-reads the origin of the projects it found before
//! answering (a remote changed since is not reused), and one that misses
//! re-reads every origin (one bounded `git config` per project), so a remote
//! added or changed while the service runs is still found; `OriginRefresher`
//! keeps those passes shared and rare. A stored origin is only written for
//! the folder it was read from: a project relocated meanwhile keeps its own.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::stream::{self, StreamExt};
use sqlx::SqlitePool;

use super::models::Project;
use super::remote_identity::{self, RemoteIdentity};
use super::remote_url::public_url;
use super::repository;
use crate::error::AppError;
use crate::shared::git_cli::run_git_readonly_bounded;
use crate::shared::singleflight::Singleflight;

/// Concurrent `git config` reads during a refresh pass.
const REFRESH_CONCURRENCY: usize = 8;
/// A lookup miss refreshes at most this often: a client probing an unknown
/// remote must not start one `git config` per project on every request.
const MISS_REFRESH_INTERVAL: Duration = Duration::from_secs(5);

/// A folder's origin: the URL as recorded (`public_url`: no credentials,
/// query or fragment) and its identity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin {
    pub url: String,
    pub identity: String,
}

impl Origin {
    /// Whether this origin is the repository `identity` names.
    pub fn is(&self, identity: &RemoteIdentity) -> bool {
        remote_identity::parse_identity(&self.identity)
            .is_ok_and(|found| found.same_repository(identity))
    }
}

/// Read `folder`'s `remote.origin.url`, time-bounded. `None` when the folder
/// has no origin, or one that is not a git remote (a relative path).
pub async fn read_origin(folder: &Path) -> Result<Option<Origin>, AppError> {
    let url = run_git_readonly_bounded(
        &["config", "--default", "", "--get", "remote.origin.url"],
        folder,
    )
    .await?;
    Ok(origin_from_url(&url))
}

fn origin_from_url(url: &str) -> Option<Origin> {
    let url = url.trim();
    if url.is_empty() {
        return None;
    }
    let identity = remote_identity::normalize(url).ok()?;
    Some(Origin {
        url: public_url(url),
        identity: identity.to_string(),
    })
}

/// Read and store the origin of project `id`, whose folder is `folder` (its
/// path as stored). A folder git cannot read keeps the stored value and the
/// error is returned.
pub async fn refresh_project(pool: &SqlitePool, id: i64, folder: &str) -> Result<(), AppError> {
    let origin = read_origin(Path::new(folder)).await?;
    store(pool, id, folder, origin.as_ref()).await
}

/// `project`'s origin as its folder names it now, stored when it changed. A
/// folder moved or deleted outside Cadencr keeps its last origin.
pub async fn origin_now(pool: &SqlitePool, project: &Project) -> Result<Option<Origin>, AppError> {
    let row = StoredOrigin {
        id: project.id,
        path: project.path.clone(),
        origin_url: project.origin_url.clone(),
        origin_identity: project.origin_identity.clone(),
    };
    if !folder_exists(&row).await? {
        return Ok(row.stored());
    }
    refresh_row(pool, &row).await
}

/// Store `origin` as read from `folder`; nothing when the project's stored
/// path is no longer `folder`.
async fn store(
    pool: &SqlitePool,
    id: i64,
    folder: &str,
    origin: Option<&Origin>,
) -> Result<(), AppError> {
    repository::set_origin(
        pool,
        id,
        folder,
        origin.map(|o| o.url.as_str()),
        origin.map(|o| o.identity.as_str()),
    )
    .await
}

/// A project row as a refresh pass reads it.
#[derive(sqlx::FromRow)]
struct StoredOrigin {
    id: i64,
    path: String,
    origin_url: Option<String>,
    origin_identity: Option<String>,
}

impl StoredOrigin {
    fn matches(&self, origin: Option<&Origin>) -> bool {
        self.origin_url.as_deref() == origin.map(|o| o.url.as_str())
            && self.origin_identity.as_deref() == origin.map(|o| o.identity.as_str())
    }

    fn stored(self) -> Option<Origin> {
        Some(Origin {
            url: self.origin_url?,
            identity: self.origin_identity?,
        })
    }
}

async fn folder_exists(row: &StoredOrigin) -> Result<bool, AppError> {
    tokio::fs::try_exists(&row.path).await.map_err(|error| {
        AppError::internal(format!(
            "cannot inspect project {}'s folder: {error}",
            row.id
        ))
    })
}

/// Re-read the origin of every project whose folder exists, and normalize
/// again the stored one of every other ([`restamp`]). Failures are
/// counted and logged per project: one unreadable folder must not stop the
/// others, and the caller reports the count.
pub async fn refresh_all(pool: &SqlitePool) -> Result<RefreshSummary, AppError> {
    let projects: Vec<StoredOrigin> =
        sqlx::query_as("SELECT id, path, origin_url, origin_identity FROM projects")
            .fetch_all(pool)
            .await?;
    let results: Vec<Result<(), AppError>> = stream::iter(projects)
        .map(|row| async move {
            let id = row.id;
            if !folder_exists(&row).await? {
                return restamp(pool, &row).await;
            }
            refresh_row(pool, &row)
                .await
                .map(drop)
                .inspect_err(|error| {
                    tracing::warn!(
                        project_id = id,
                        "could not read the project's origin: {error}"
                    );
                })
        })
        .buffer_unordered(REFRESH_CONCURRENCY)
        .collect()
        .await;
    Ok(RefreshSummary {
        failed: results.iter().filter(|r| r.is_err()).count(),
    })
}

/// A folder moved or deleted outside Cadencr keeps its last remote, whose
/// identity is normalized again: one an older rule stored (that dropped an
/// SSH account) must not outlive the upgrade in the readers that trust it.
async fn restamp(pool: &SqlitePool, row: &StoredOrigin) -> Result<(), AppError> {
    let Some(url) = row.origin_url.as_deref() else {
        return Ok(());
    };
    // Not a remote by today's rule: no identity, as `origin_from_url` gives.
    let identity = remote_identity::normalize(url)
        .ok()
        .map(|id| id.to_string());
    if identity == row.origin_identity {
        return Ok(());
    }
    repository::set_origin(pool, row.id, &row.path, Some(url), identity.as_deref()).await
}

/// Write the origin only when it changed: the pass runs on the single writer
/// connection, which agent streams also wait on.
async fn refresh_row(pool: &SqlitePool, row: &StoredOrigin) -> Result<Option<Origin>, AppError> {
    let origin = read_origin(Path::new(&row.path)).await?;
    if !row.matches(origin.as_ref()) {
        store(pool, row.id, &row.path, origin.as_ref()).await?;
    }
    Ok(origin)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefreshSummary {
    pub failed: usize,
}

/// Fill and refresh every project's origin once, after startup, off the
/// startup critical path.
pub fn spawn_startup_backfill(pool: SqlitePool) {
    tokio::spawn(async move {
        match refresh_all(&pool).await {
            Ok(RefreshSummary { failed: 0 }) => {}
            Ok(summary) => tracing::warn!(
                failed = summary.failed,
                "some project origins could not be read"
            ),
            Err(error) => tracing::error!("project origin backfill failed: {error}"),
        }
    });
}

/// The refresh passes lookup misses start: concurrent misses share one pass,
/// and a miss within `MISS_REFRESH_INTERVAL` of the last pass reuses it.
#[derive(Clone, Default)]
pub struct OriginRefresher {
    flight: Arc<Singleflight<(), Result<RefreshSummary, String>>>,
    last_pass: Arc<Mutex<Option<Instant>>>,
}

impl OriginRefresher {
    pub fn new() -> Self {
        Self::default()
    }

    /// Refresh unless a pass just ran; returns what the pass could not read
    /// (nothing when it was skipped).
    async fn refresh_on_miss(&self, pool: &SqlitePool) -> Result<RefreshSummary, AppError> {
        let fresh = self
            .last_pass
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some_and(|at| at.elapsed() < MISS_REFRESH_INTERVAL);
        if fresh {
            return Ok(RefreshSummary { failed: 0 });
        }
        let pass = self.flight.run((), || async {
            let summary = refresh_all(pool).await.map_err(|e| e.to_string())?;
            *self.last_pass.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
            Ok(summary)
        });
        pass.await.map_err(AppError::internal)
    }
}

/// The local project for `identity`: among projects with that identity whose
/// folder still has it, the oldest whose folder exists, else the oldest.
/// `NotFound` when none has it.
pub async fn find_by_origin(
    pool: &SqlitePool,
    refresher: &OriginRefresher,
    identity: &RemoteIdentity,
) -> Result<Project, AppError> {
    if let Some(project) = best_match(verified(pool, identity).await?) {
        return Ok(project);
    }
    let summary = refresher.refresh_on_miss(pool).await?;
    best_match(verified(pool, identity).await?).ok_or_else(|| {
        let unread = match summary.failed {
            0 => String::new(),
            n => format!(" (the origin of {n} project(s) could not be read; see the service log)"),
        };
        AppError::Coded {
            status: axum::http::StatusCode::NOT_FOUND,
            code: "PROJECT_ORIGIN_NOT_FOUND",
            message: format!("no project here has the remote {identity}{unread}"),
        }
    })
}

/// The projects stored with `identity`, each re-read from its folder: one
/// whose remote changed since is updated and left out. A folder that is gone
/// cannot be re-read and keeps its stored origin (`best_match` ranks it last);
/// so does one git cannot read now (a slow mount, a lock), after the verified
/// ones, so one unreadable folder does not make the repository unreachable.
async fn verified(pool: &SqlitePool, identity: &RemoteIdentity) -> Result<Vec<Project>, AppError> {
    let mut kept = Vec::new();
    let mut unread = Vec::new();
    for project in repository::projects_with_identity(pool, identity).await? {
        if project.path_missing {
            if stored_url_is(&project, identity) {
                kept.push(project);
            }
            continue;
        }
        let origin = match read_origin(Path::new(&project.path)).await {
            Ok(origin) => origin,
            Err(error) => {
                tracing::warn!(
                    project_id = project.id,
                    "origin could not be re-read, its stored remote is used: {error}"
                );
                if stored_url_is(&project, identity) {
                    unread.push(project);
                }
                continue;
            }
        };
        if origin.as_ref().is_some_and(|origin| origin.is(identity)) {
            kept.push(project);
        } else {
            store(pool, project.id, &project.path, origin.as_ref()).await?;
        }
    }
    kept.extend(unread);
    Ok(kept)
}

/// Whether a project whose folder cannot be read names `identity` by its
/// stored remote, normalized now: an identity stored by an older rule (one
/// that dropped an SSH account) is not taken at its word.
fn stored_url_is(project: &Project, identity: &RemoteIdentity) -> bool {
    let origin = project.origin_url.as_deref().and_then(origin_from_url);
    origin.is_some_and(|origin| origin.is(identity))
}

fn best_match(projects: Vec<Project>) -> Option<Project> {
    let mut projects = projects.into_iter();
    let first = projects.next()?;
    if !first.path_missing {
        return Some(first);
    }
    Some(projects.find(|p| !p.path_missing).unwrap_or(first))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::projects::test_git::git;
    use crate::shared::test_query_plan::migrated_pool;

    fn id(text: &str) -> RemoteIdentity {
        remote_identity::normalize(text).unwrap()
    }

    fn not_found(result: Result<Project, AppError>) -> bool {
        matches!(
            result,
            Err(AppError::Coded {
                code: "PROJECT_ORIGIN_NOT_FOUND",
                ..
            })
        )
    }

    #[test]
    fn urls_become_origins_with_credentials_removed() {
        assert_eq!(
            origin_from_url("https://me:secret@github.com/o/r.git?token=x\n"),
            Some(Origin {
                url: "https://github.com/o/r.git".into(),
                identity: "github.com/o/r".into(),
            })
        );
        assert_eq!(origin_from_url(""), None);
        assert_eq!(origin_from_url("relative-dir"), None);
    }

    #[tokio::test]
    async fn reads_a_folders_origin_or_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_origin(dir.path()).await.unwrap(), None);
        git(dir.path(), &["init", "-q"]);
        assert_eq!(read_origin(dir.path()).await.unwrap(), None);
        git(
            dir.path(),
            &["remote", "add", "origin", "git@github.com:Acme/Tool.git"],
        );
        assert_eq!(
            read_origin(dir.path()).await.unwrap().unwrap().identity,
            "github.com/Acme/Tool"
        );
    }

    #[tokio::test]
    async fn lookup_finds_a_remote_added_after_creation_and_follows_changes() {
        let pool = migrated_pool().await;
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        let project =
            super::super::service::create_project(&pool, "tool", dir.path().to_str().unwrap())
                .await
                .unwrap();
        assert_eq!(project.origin_identity, None);
        let refresher = OriginRefresher::new();
        assert!(not_found(
            find_by_origin(&pool, &refresher, &id("https://github.com/acme/tool")).await
        ));

        git(
            dir.path(),
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/acme/tool.git",
            ],
        );
        // The miss just refreshed: another one this soon reuses that pass.
        assert!(not_found(
            find_by_origin(&pool, &refresher, &id("git@github.com:acme/tool.git")).await
        ));
        let found = find_by_origin(
            &pool,
            &OriginRefresher::new(),
            &id("git@github.com:acme/tool.git"),
        )
        .await
        .unwrap();
        assert_eq!(found.id, project.id);
        assert_eq!(
            found.origin_identity.as_deref(),
            Some("github.com/acme/tool")
        );

        git(
            dir.path(),
            &[
                "remote",
                "set-url",
                "origin",
                "git@github.com:acme/renamed.git",
            ],
        );
        // The project found by its stored remote is checked first: the
        // stale `acme/tool` is not reused, even within the miss interval.
        assert!(not_found(
            find_by_origin(&pool, &refresher, &id("git@github.com:acme/tool.git")).await
        ));
        let found = find_by_origin(
            &pool,
            &OriginRefresher::new(),
            &id("github.com/ACME/Renamed"),
        )
        .await
        .unwrap();
        assert_eq!(found.id, project.id);
    }

    /// A project whose folder is gone keeps the identity an older rule stored
    /// (`box.lan/repo` for `alice@box.lan:repo`) until the refresh pass: it
    /// is not found under it, then found under the identity read now.
    #[tokio::test]
    async fn a_missing_folders_stale_identity_is_refused_then_rewritten() {
        let pool = migrated_pool().await;
        sqlx::query(
            "INSERT INTO projects (name, path, origin_url, origin_identity) \
             VALUES ('repo', '/gone/repo', 'alice@box.lan:repo.git', 'box.lan/repo')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let refresher = OriginRefresher::new();
        let stale = remote_identity::parse_identity("box.lan/repo").unwrap();
        assert!(not_found(find_by_origin(&pool, &refresher, &stale).await));

        refresh_all(&pool).await.unwrap();
        let stored: Option<String> =
            sqlx::query_scalar("SELECT origin_identity FROM projects WHERE path = '/gone/repo'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(stored.as_deref(), Some("box.lan/~alice/repo"));
        let current = id("alice@box.lan:repo.git");
        assert!(find_by_origin(&pool, &refresher, &current).await.is_ok());
        assert!(not_found(find_by_origin(&pool, &refresher, &stale).await));
    }

    #[tokio::test]
    async fn off_the_big_forges_case_and_port_tell_remotes_apart() {
        let pool = migrated_pool().await;
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        git(
            dir.path(),
            &["remote", "add", "origin", "https://git.corp:8443/Team/Repo"],
        );
        let path = dir.path().to_str().unwrap();
        super::super::service::create_project(&pool, "repo", path)
            .await
            .unwrap();
        let refresher = OriginRefresher::new();
        for other in [
            "https://git.corp/Team/Repo",
            "https://git.corp:8443/team/repo",
        ] {
            assert!(
                not_found(find_by_origin(&pool, &refresher, &id(other)).await),
                "{other}"
            );
        }
        let found = find_by_origin(&pool, &refresher, &id("git.corp:8443/Team/Repo")).await;
        assert!(
            found.is_err(),
            "an identity is not a URL: the port reads as a path"
        );
        let identity = remote_identity::parse_identity("git.corp:8443/Team/Repo").unwrap();
        assert!(find_by_origin(&pool, &refresher, &identity).await.is_ok());
    }

    #[tokio::test]
    async fn an_origin_read_before_a_relocation_is_not_stored_after_it() {
        let pool = migrated_pool().await;
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        let path = dir.path().to_str().unwrap();
        let project = super::super::service::create_project(&pool, "tool", path)
            .await
            .unwrap();
        let read_from = project.path.clone();
        sqlx::query("UPDATE projects SET path = '/moved/elsewhere' WHERE id = ?")
            .bind(project.id)
            .execute(&pool)
            .await
            .unwrap();
        let stale = origin_from_url("https://github.com/acme/old");
        store(&pool, project.id, &read_from, stale.as_ref())
            .await
            .unwrap();
        let stored: Option<String> =
            sqlx::query_scalar("SELECT origin_identity FROM projects WHERE id = ?")
                .bind(project.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(stored, None);
    }

    #[tokio::test]
    async fn creation_records_the_origin() {
        let pool = migrated_pool().await;
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        git(
            dir.path(),
            &[
                "remote",
                "add",
                "origin",
                "ssh://git@gitlab.com:22/g/sub/r.git",
            ],
        );
        let project =
            super::super::service::create_project(&pool, "r", dir.path().to_str().unwrap())
                .await
                .unwrap();
        assert_eq!(
            project.origin_identity.as_deref(),
            Some("gitlab.com/g/sub/r")
        );
        assert_eq!(
            project.origin_url.as_deref(),
            Some("ssh://git@gitlab.com:22/g/sub/r.git")
        );
    }
}
