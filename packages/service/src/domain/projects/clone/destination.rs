//! What the clone folder already holds, and the names the new project may get.

use std::path::{Path, PathBuf};

use super::error::{CloneError, CloneErrorCode, CloneErrorDetail};
use super::place::{self, Folder, Occupant, PlaceError};
use crate::domain::projects::origin::read_origin;
use crate::domain::projects::remote_identity::RemoteIdentity;
use crate::domain::projects::service::validate_project_name;
use crate::error::AppError;
use crate::shared::app_paths;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DestinationPlan {
    /// Missing or empty: clone into it.
    Clone,
    /// Already this repository: register it as it is.
    Register,
}

/// Where `identity` is cloned under `root`: its key (`destination_key`) and
/// full path.
pub struct Destination {
    pub root: PathBuf,
    pub key: String,
    pub path: PathBuf,
}

impl Destination {
    pub fn new(root: &Path, identity: &RemoteIdentity) -> Result<Self, AppError> {
        let key = identity.destination_key();
        let path = app_paths::clone_dir_under(root, &key).map_err(AppError::internal)?;
        Ok(Self {
            root: root.to_path_buf(),
            key,
            path,
        })
    }
}

/// Decide what to do with the destination for `identity`. A folder holding
/// anything else, or a link or another repository on the way, is a
/// `destination_conflict`, never touched.
pub async fn inspect(
    destination: &Destination,
    identity: &RemoteIdentity,
) -> Result<Result<DestinationPlan, CloneError>, AppError> {
    let conflict = |detail, output: String| {
        Ok(Err(CloneError::new(
            CloneErrorCode::DestinationConflict,
            Some(detail),
            identity.host(),
        )
        .with_output(output, String::new())))
    };
    let root = destination.root.clone();
    let key = destination.key.clone();
    let occupant = blocking(move || {
        let root = Folder::open_root(&root)?;
        match place::parent_of(&root, &key, false)? {
            Some((parent, name)) => place::occupant(&parent, &name),
            None => Ok(Occupant::Nothing),
        }
    })
    .await?;
    let occupant = match occupant {
        Ok(occupant) => occupant,
        Err(PlaceError::Unsafe(problem)) => return conflict(CloneErrorDetail::UnsafePath, problem),
        Err(PlaceError::Io(error)) => {
            return Err(AppError::internal(format!(
                "cannot inspect the clone folder: {error}"
            )))
        }
    };
    match occupant {
        Occupant::Nothing | Occupant::EmptyFolder => Ok(Ok(DestinationPlan::Clone)),
        Occupant::Other => conflict(CloneErrorDetail::NotEmpty, String::new()),
        Occupant::Repository => match read_origin(&destination.path).await? {
            Some(origin) if origin.is(identity) => Ok(Ok(DestinationPlan::Register)),
            _ => conflict(CloneErrorDetail::OtherRepository, String::new()),
        },
    }
}

/// Run blocking file system work off the runtime.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| AppError::internal(format!("clone folder task failed: {error}")))
}

/// The names the project cloned from `identity` may get, best first: the
/// repository name, `owner-repo`, the name numbered, then one that is surely
/// free. Every one is a valid project name (`validate_project_name`), checked
/// before anything is cloned; registration takes the first free one.
pub fn name_candidates(identity: &RemoteIdentity) -> Result<Vec<String>, AppError> {
    let repo = displayable(identity.repo());
    let owner = identity.owner().replace('/', "-");
    let mut candidates = vec![repo.clone()];
    if !owner.is_empty() {
        candidates.push(displayable(&format!("{owner}-{repo}")));
    }
    candidates.extend((2..=1000).map(|n| format!("{repo}-{n}")));
    candidates.push(format!("{repo}-{}", uuid::Uuid::new_v4().simple()));
    candidates
        .into_iter()
        .map(|name| validate_project_name(&name))
        .collect()
}

/// A project name: no leading `.` (`.github` → `github`), no `..` (`a..b` →
/// `a.b`), and at least one alphanumeric character.
fn displayable(name: &str) -> String {
    let mut text = name.trim_start_matches('.').to_string();
    while text.contains("..") {
        text = text.replace("..", ".");
    }
    if text.chars().any(|c| c.is_ascii_alphanumeric()) {
        text
    } else {
        "project".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::projects::remote_identity::normalize;
    use crate::domain::projects::test_git::git;

    #[test]
    fn names_are_valid_project_names_before_any_clone() {
        let first = |url: &str| name_candidates(&normalize(url).unwrap()).unwrap();
        let tool = first("git@github.com:acme/tool.git");
        assert_eq!(&tool[..3], ["tool", "acme-tool", "tool-2"]);
        assert_eq!(first("gitlab.com/g/sub/tool")[1], "g-sub-tool");
        assert_eq!(first("github.com/acme/.github")[0], "github");
        assert_eq!(first("https://h/o/a..b")[0], "a.b");
        assert_eq!(first("https://h/o/a...b")[1], "o-a.b");
        assert_eq!(first("https://h/o/---")[0], "project");
    }

    #[tokio::test]
    async fn destinations_are_cloned_into_registered_or_refused() {
        let root = tempfile::tempdir().unwrap();
        let identity = normalize("github.com/acme/tool").unwrap();
        let plan = |id: &str| {
            let identity = normalize(id).unwrap();
            let destination = Destination::new(root.path(), &identity).unwrap();
            async move { inspect(&destination, &identity).await.unwrap() }
        };
        assert_eq!(
            plan("github.com/acme/tool").await,
            Ok(DestinationPlan::Clone)
        );
        let destination = Destination::new(root.path(), &identity).unwrap();
        std::fs::create_dir_all(&destination.path).unwrap();
        assert_eq!(
            plan("github.com/acme/tool").await,
            Ok(DestinationPlan::Clone)
        );

        std::fs::write(destination.path.join("x"), "x").unwrap();
        assert_eq!(
            plan("github.com/acme/tool").await.unwrap_err().detail,
            Some(CloneErrorDetail::NotEmpty)
        );
        std::fs::remove_file(destination.path.join("x")).unwrap();

        git(&destination.path, &["init", "-q"]);
        let add = [
            "remote",
            "add",
            "origin",
            "https://github.com/Acme/Tool.git",
        ];
        git(&destination.path, &add);
        assert_eq!(
            plan("github.com/acme/tool").await,
            Ok(DestinationPlan::Register)
        );
        let set = [
            "remote",
            "set-url",
            "origin",
            "https://github.com/acme/other.git",
        ];
        git(&destination.path, &set);
        assert_eq!(
            plan("github.com/acme/tool").await.unwrap_err().detail,
            Some(CloneErrorDetail::OtherRepository)
        );
    }

    #[tokio::test]
    async fn case_tells_repositories_apart_off_the_big_forges() {
        let root = tempfile::tempdir().unwrap();
        let lower = normalize("https://git.corp/team/repo").unwrap();
        let upper = normalize("https://git.corp/Team/Repo").unwrap();
        let (a, b) = (
            Destination::new(root.path(), &lower).unwrap(),
            Destination::new(root.path(), &upper).unwrap(),
        );
        assert_ne!(a.path, b.path);
        std::fs::create_dir_all(&a.path).unwrap();
        git(&a.path, &["init", "-q"]);
        git(
            &a.path,
            &["remote", "add", "origin", "https://git.corp/team/repo"],
        );
        assert_eq!(
            inspect(&a, &lower).await.unwrap(),
            Ok(DestinationPlan::Register)
        );
        // Even where the disk ignores case, the other spelling has its own folder.
        assert_eq!(
            inspect(&b, &upper).await.unwrap(),
            Ok(DestinationPlan::Clone)
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_on_the_way_is_a_conflict_that_touches_nothing() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("github.com")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("github.com/acme")).unwrap();
        let identity = normalize("github.com/acme/tool").unwrap();
        let destination = Destination::new(root.path(), &identity).unwrap();
        let refused = inspect(&destination, &identity).await.unwrap().unwrap_err();
        assert_eq!(refused.detail, Some(CloneErrorDetail::UnsafePath));
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    }
}
