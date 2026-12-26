//! The repository a launch for another machine names: the project's
//! `origin`, read from its folder when the launch is made (and stored), not
//! the value cached on `projects`, which a remote changed while the service
//! runs leaves stale until the next pass. A folder moved or deleted outside
//! Cadencr names its last stored origin. The launch then keeps the value it
//! was made with (`mesh_launch_queue.remote_url`, `origin_identity`).

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use utoipa::ToSchema;

use crate::domain::mesh::state::{MeshContext, MeshState};
use crate::domain::projects::origin::{origin_now, Origin};
use crate::domain::projects::remote_identity;
use crate::domain::projects::repository::get_project;
use crate::error::AppError;

pub fn router() -> Router<MeshContext> {
    Router::new().route("/api/mesh/projects/{id}/origin", get(get_launch_origin))
}

/// A project's origin as it is now; both `null` when it has none.
#[derive(Debug, Serialize, ToSchema)]
pub struct LaunchOrigin {
    pub origin_url: Option<String>,
    pub origin_identity: Option<String>,
}

/// Project `id`'s origin read from its folder now, for a conversation this
/// client starts on another machine.
#[utoipa::path(get, path = "/api/mesh/projects/{id}/origin", tag = "mesh",
    params(("id" = i64, Path, description = "Project id")),
    responses((status = 200, body = LaunchOrigin), (status = 404, description = "No such project")))]
pub async fn get_launch_origin(
    State(state): State<MeshState>,
    Path(id): Path<i64>,
) -> Result<Json<LaunchOrigin>, AppError> {
    let (_, origin) = read_now(&state, id).await?;
    Ok(Json(LaunchOrigin {
        origin_url: origin.as_ref().map(|origin| origin.url.clone()),
        origin_identity: origin.map(|origin| origin.identity),
    }))
}

/// `(remote_url, origin_identity)` of a project of this machine, read now,
/// for another machine to find or clone. Refused when that machine could read
/// the remote as another repository: an SSH home path whose account the URL
/// leaves to each machine's login (`box:repo`).
pub(crate) async fn project_origin(
    state: &MeshState,
    project_id: i64,
) -> Result<(String, String), AppError> {
    match read_now(state, project_id).await? {
        (name, Some(Origin { url, identity })) => {
            refuse_a_remote_without_an_account(project_id, &name, &url, &identity)?;
            Ok((url, identity))
        }
        (name, None) => Err(AppError::coded(
            StatusCode::CONFLICT,
            "PROJECT_NO_ORIGIN",
            format!(
                "Project {name} has no git remote `origin`, so no other machine can get it. Add \
                 one and push the branch, then retry."
            ),
        )),
    }
}

fn refuse_a_remote_without_an_account(
    project_id: i64,
    name: &str,
    url: &str,
    identity: &str,
) -> Result<(), AppError> {
    let parsed = remote_identity::parse_identity(identity)
        .map_err(|error| AppError::internal(format!("project {project_id}'s remote: {error}")))?;
    if parsed.same_on_every_machine() {
        return Ok(());
    }
    Err(AppError::coded(
        StatusCode::CONFLICT,
        "PROJECT_ORIGIN_NO_ACCOUNT",
        format!(
            "Project {name}'s remote {url} names no SSH account: each machine would look for \
             it in its own login's home and could reach another repository. Write the \
             account in it (`git remote set-url origin user@host:path`), then retry."
        ),
    ))
}

/// The project's name and its origin read from its folder now.
async fn read_now(
    state: &MeshState,
    project_id: i64,
) -> Result<(String, Option<Origin>), AppError> {
    let project = get_project(&state.read_pool, project_id).await?;
    let origin = origin_now(&state.write_pool, &project).await?;
    Ok((project.name, origin))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::launch_queue::test_support::{mesh, ORIGIN};
    use crate::shared::git_cli::run_git;

    const MOVED: &str = "github.com/acme/moved";

    /// The remote was changed while the service runs: the cached origin is
    /// stale, and a launch made now names the repository the folder has.
    #[tokio::test]
    async fn a_launch_names_the_origin_the_folder_has_now() {
        let (state, project) = mesh().await;
        let folder = get_project(&state.read_pool, project).await.unwrap().path;
        let moved = format!("https://{MOVED}.git");
        run_git(
            &["remote", "set-url", "origin", &moved],
            std::path::Path::new(&folder),
        )
        .await
        .unwrap();
        let cached = get_project(&state.read_pool, project).await.unwrap();
        assert_eq!(cached.origin_identity.as_deref(), Some(ORIGIN));

        assert_eq!(
            project_origin(&state, project).await.unwrap(),
            (moved.clone(), MOVED.to_string())
        );
        let Json(read) = get_launch_origin(State(state.state.clone()), Path(project))
            .await
            .unwrap();
        assert_eq!(read.origin_url.as_deref(), Some(moved.as_str()));
        assert_eq!(read.origin_identity.as_deref(), Some(MOVED));
        let stored = get_project(&state.read_pool, project).await.unwrap();
        assert_eq!(stored.origin_identity.as_deref(), Some(MOVED));
    }

    #[tokio::test]
    async fn a_removed_origin_refuses_the_launch() {
        let (state, project) = mesh().await;
        let folder = get_project(&state.read_pool, project).await.unwrap().path;
        run_git(
            &["remote", "remove", "origin"],
            std::path::Path::new(&folder),
        )
        .await
        .unwrap();
        let error = project_origin(&state, project).await.unwrap_err();
        assert_eq!(error.code(), "PROJECT_NO_ORIGIN");
        let Json(read) = get_launch_origin(State(state.state), Path(project))
            .await
            .unwrap();
        assert_eq!((read.origin_url, read.origin_identity), (None, None));
    }

    #[tokio::test]
    async fn a_remote_without_an_ssh_account_never_leaves_this_machine() {
        let (state, project) = mesh().await;
        let folder = get_project(&state.read_pool, project).await.unwrap().path;
        let folder = std::path::Path::new(&folder);
        assert!(project_origin(&state, project).await.is_ok());
        run_git(&["remote", "set-url", "origin", "box.lan:repo.git"], folder)
            .await
            .unwrap();
        let error = project_origin(&state, project).await.unwrap_err();
        assert_eq!(error.code(), "PROJECT_ORIGIN_NO_ACCOUNT");
        let url = "alice@box.lan:repo.git";
        run_git(&["remote", "set-url", "origin", url], folder)
            .await
            .unwrap();
        assert_eq!(
            project_origin(&state, project).await.unwrap(),
            (url.to_string(), "box.lan/~alice/repo".to_string())
        );
    }

    /// A folder moved or deleted outside Cadencr names nothing else: the
    /// launch takes the origin last read from it.
    #[tokio::test]
    async fn a_missing_folder_launches_with_its_last_origin() {
        let (state, project) = mesh().await;
        let folder = get_project(&state.read_pool, project).await.unwrap().path;
        std::fs::remove_dir_all(&folder).unwrap();

        let (url, identity) = project_origin(&state, project).await.unwrap();
        assert_eq!(identity, ORIGIN);
        assert!(url.contains(ORIGIN), "{url}");
    }
}
