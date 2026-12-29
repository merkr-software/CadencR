//! The folders a project's conversations can have run in: its own, and its
//! copy in each live worktree of the repository.

use std::path::{Path, PathBuf};

use cadencr_git::commands::{canonical_dir, list_worktrees, WorktreeRoots};
use cadencr_git::feature_dir::{is_worktree_unavailable, require_linked_checkout};
use cadencr_git::git_status::DETACHED_HEAD;
use cadencr_git::models::WorktreeInfo;

use super::models::{ImportLocation, ImportLocationKind};
use crate::error::AppError;
use crate::shared::git_context::has_git_metadata;

struct Folder {
    location: ImportLocation,
    /// The folder as recorded, then resolved: a provider may have saved
    /// either (`/var/x` is `/private/var/x` on macOS).
    spellings: Vec<PathBuf>,
}

impl Folder {
    fn new(kind: ImportLocationKind, path: PathBuf, branch: Option<String>) -> Self {
        let mut spellings = vec![path.clone(), canonical_dir(&path)];
        spellings.dedup();
        Self {
            location: ImportLocation {
                kind,
                path: path.to_string_lossy().into_owned(),
                branch,
            },
            spellings,
        }
    }
}

pub(super) struct ProjectFolders(Vec<Folder>);

impl ProjectFolders {
    /// The project's folder first. A folder outside Git has no worktree.
    pub async fn of(project_path: &str) -> Result<Self, AppError> {
        let project = PathBuf::from(project_path);
        let mut folders = vec![Folder::new(
            ImportLocationKind::Project,
            project.clone(),
            None,
        )];
        if has_git_metadata(&project).await? {
            folders.extend(worktree_folders(&project).await?);
        }
        Ok(Self(folders))
    }

    pub fn directories(&self) -> Vec<PathBuf> {
        self.0
            .iter()
            .flat_map(|folder| folder.spellings.iter().cloned())
            .collect()
    }

    /// The folder a conversation that ran in `cwd` belongs to.
    pub fn location_of(&self, cwd: &Path) -> Option<&ImportLocation> {
        let find = |cwd: &Path| {
            self.0
                .iter()
                .find(|folder| folder.spellings.iter().any(|spelling| spelling == cwd))
                .map(|folder| &folder.location)
        };
        find(cwd).or_else(|| find(&canonical_dir(cwd)))
    }
}

/// Whether the conversation's folder is still there. A worktree can be
/// removed between the list and the import.
pub(super) async fn is_available(
    project_path: &str,
    location: &ImportLocation,
) -> Result<bool, AppError> {
    if location.kind == ImportLocationKind::Project {
        return Ok(true);
    }
    let folders = ProjectFolders::of(project_path).await?;
    Ok(folders.location_of(Path::new(&location.path)).is_some())
}

/// The project's copy in each worktree Git knows and the disk holds. In a
/// monorepo that is `<worktree root>/<path of the project>`.
async fn worktree_folders(project: &Path) -> Result<Vec<Folder>, AppError> {
    let entries = list_worktrees(project).await?;
    let project = project.to_path_buf();
    let copies = tokio::task::spawn_blocking(move || {
        let project = canonical_dir(&project);
        let roots = WorktreeRoots::new(entries);
        let subpath = roots.project_subpath_canonical(&project);
        roots
            .copies(&subpath)
            .filter(|(_, copy)| *copy != project && copy.is_dir())
            .map(|(worktree, _)| {
                // Without the trailing separator an empty subpath adds.
                let cwd = Path::new(&worktree.path).join(&subpath);
                let cwd = cwd.components().collect::<PathBuf>();
                (worktree.clone(), cwd)
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|error| AppError::internal(format!("Failed to inspect worktrees: {error}")))?;
    let checked = copies
        .into_iter()
        .map(|(worktree, cwd)| linked_folder(worktree, cwd));
    let folders = futures::future::try_join_all(checked).await?;
    Ok(folders.into_iter().flatten().collect())
}

/// `None` for the repository's main checkout, which no conversation can take
/// as its worktree, and for a worktree Git lists but cannot use any more.
async fn linked_folder(worktree: WorktreeInfo, cwd: PathBuf) -> Result<Option<Folder>, AppError> {
    match require_linked_checkout(&cwd, Path::new(&worktree.path)).await {
        Ok(_) => {}
        Err(error) if is_worktree_unavailable(&error) => return Ok(None),
        Err(error) => return Err(error),
    }
    let branch = Some(worktree.branch).filter(|branch| branch != DETACHED_HEAD);
    Ok(Some(Folder::new(ImportLocationKind::Worktree, cwd, branch)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::git_cli::run_git;

    async fn git(repo: &Path, args: &[&str]) {
        run_git(args, repo).await.unwrap();
    }

    /// A repository with `packages/app` committed.
    async fn repository(root: &Path) -> PathBuf {
        let repo = root.join("repo");
        std::fs::create_dir_all(repo.join("packages/app")).unwrap();
        std::fs::write(repo.join("packages/app/README.md"), "x").unwrap();
        git(&repo, &["init", "-q"]).await;
        git(&repo, &["add", "."]).await;
        let identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
        let commit = ["-c", "commit.gpgsign=false", "commit", "-qm", "init"];
        git(&repo, &[identity.as_slice(), &commit].concat()).await;
        repo
    }

    async fn add_worktree(repo: &Path, path: &Path, checkout: &[&str]) {
        let path = path.to_str().unwrap();
        git(
            repo,
            &[["worktree", "add", "-q"].as_slice(), checkout, &[path]].concat(),
        )
        .await;
    }

    async fn worktrees_of(project: &Path) -> Vec<(PathBuf, Option<String>)> {
        ProjectFolders::of(project.to_str().unwrap())
            .await
            .unwrap()
            .0
            .into_iter()
            .filter(|folder| folder.location.kind == ImportLocationKind::Worktree)
            .map(|folder| (PathBuf::from(folder.location.path), folder.location.branch))
            .collect()
    }

    #[tokio::test]
    async fn only_live_worktrees_are_folders_of_the_project() {
        let root = tempfile::tempdir().unwrap();
        // Git prints resolved paths.
        let root = canonical_dir(root.path());
        let repo = repository(&root).await;
        for name in ["live", "removed", "deleted"] {
            add_worktree(&repo, &root.join(name), &["-b", name]).await;
        }
        add_worktree(&repo, &root.join("detached"), &["--detach"]).await;
        let removed = root.join("removed");
        git(&repo, &["worktree", "remove", removed.to_str().unwrap()]).await;
        // Still registered, but gone from the disk.
        std::fs::remove_dir_all(root.join("deleted")).unwrap();

        let mut found = worktrees_of(&repo).await;
        found.sort();
        let expected = [
            (root.join("detached"), None),
            (root.join("live"), Some("live".to_string())),
        ];
        assert_eq!(found, expected);

        // Seen from a worktree registered as a project, the main checkout is
        // not one a conversation can be attached to.
        let from_live = worktrees_of(&root.join("live")).await;
        assert_eq!(from_live, [(root.join("detached"), None)]);
    }

    #[tokio::test]
    async fn a_subfolder_project_matches_its_copy_in_a_worktree() {
        let root = tempfile::tempdir().unwrap();
        let root = canonical_dir(root.path());
        let repo = repository(&root).await;
        add_worktree(&repo, &root.join("wt"), &["-b", "feat"]).await;
        let project = repo.join("packages/app");

        let folders = ProjectFolders::of(project.to_str().unwrap()).await.unwrap();
        let copy = root.join("wt/packages/app");
        let location = folders.location_of(&copy).unwrap().clone();
        assert_eq!(location.kind, ImportLocationKind::Worktree);
        assert_eq!(location.branch.as_deref(), Some("feat"));
        // The worktree's root is another project's folder.
        assert!(folders.location_of(&root.join("wt")).is_none());

        let project = project.to_str().unwrap();
        assert!(is_available(project, &location).await.unwrap());
        std::fs::remove_dir_all(&copy).unwrap();
        assert!(!is_available(project, &location).await.unwrap());
    }

    #[tokio::test]
    async fn a_folder_matches_through_an_alias_and_needs_no_git() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        let alias = root.path().join("alias");
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &alias).unwrap();

        let folders = ProjectFolders::of(alias.to_str().unwrap()).await.unwrap();
        let expected = folders.location_of(&alias).unwrap();
        assert_eq!(expected.kind, ImportLocationKind::Project);
        assert_eq!(expected.path, alias.to_str().unwrap());
        assert_eq!(folders.location_of(&canonical_dir(&real)), Some(expected));
        assert!(folders.directories().contains(&canonical_dir(&real)));
        assert!(folders.location_of(&root.path().join("other")).is_none());
    }
}
