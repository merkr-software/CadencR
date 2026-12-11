//! What the clone folder already holds, and the name the new project gets.

use std::collections::HashSet;
use std::path::Path;

use sqlx::SqlitePool;

use super::error::{CloneError, CloneErrorCode, CloneErrorDetail};
use crate::domain::projects::origin::read_origin;
use crate::domain::projects::remote_identity::RemoteIdentity;
use crate::domain::settings_store::paths::sanitize_stem;
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DestinationPlan {
    /// Missing or empty: clone into it.
    Clone,
    /// Already this repository: register it as it is.
    Register,
}

/// Decide what to do with `destination` for `identity`. A folder holding
/// anything else is a `destination_conflict`, never overwritten.
pub async fn inspect(
    destination: &Path,
    identity: &RemoteIdentity,
) -> Result<Result<DestinationPlan, CloneError>, AppError> {
    let conflict = |detail| {
        Ok(Err(CloneError::new(
            CloneErrorCode::DestinationConflict,
            Some(detail),
            identity.host(),
        )))
    };
    let metadata = match tokio::fs::symlink_metadata(destination).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Ok(DestinationPlan::Clone))
        }
        Err(error) => {
            return Err(AppError::internal(format!(
                "cannot inspect the clone folder: {error}"
            )))
        }
    };
    if !metadata.is_dir() {
        return conflict(CloneErrorDetail::NotEmpty);
    }
    let mut entries = tokio::fs::read_dir(destination)
        .await
        .map_err(|error| AppError::internal(format!("cannot read the clone folder: {error}")))?;
    let empty = entries
        .next_entry()
        .await
        .map_err(|error| AppError::internal(format!("cannot read the clone folder: {error}")))?
        .is_none();
    if empty {
        return Ok(Ok(DestinationPlan::Clone));
    }
    let is_repository = tokio::fs::try_exists(destination.join(".git"))
        .await
        .map_err(|error| AppError::internal(format!("cannot inspect the clone folder: {error}")))?;
    if !is_repository {
        return conflict(CloneErrorDetail::NotEmpty);
    }
    match read_origin(destination).await? {
        Some(origin) if origin.identity.eq_ignore_ascii_case(&identity.to_string()) => {
            Ok(Ok(DestinationPlan::Register))
        }
        _ => conflict(CloneErrorDetail::OtherRepository),
    }
}

/// A name for the project cloned from `identity` whose settings file no other
/// project uses (projects sharing a name share settings): the repository
/// name, else `owner-repo`, else the repository name numbered.
pub async fn project_name(
    pool: &SqlitePool,
    identity: &RemoteIdentity,
) -> Result<String, AppError> {
    let names: Vec<String> = sqlx::query_scalar("SELECT name FROM projects")
        .fetch_all(pool)
        .await?;
    let taken: HashSet<String> = names.iter().map(|name| sanitize_stem(name)).collect();
    Ok(first_free_name(identity, &taken))
}

fn first_free_name(identity: &RemoteIdentity, taken: &HashSet<String>) -> String {
    let repo = displayable(identity.repo());
    let owner = identity.owner().replace('/', "-");
    let mut candidates = vec![repo.clone()];
    if !owner.is_empty() {
        candidates.push(displayable(&format!("{owner}-{repo}")));
    }
    candidates.extend((2..).take(1000).map(|n| format!("{repo}-{n}")));
    candidates
        .into_iter()
        .find(|name| !taken.contains(&sanitize_stem(name)))
        .unwrap_or_else(|| format!("{repo}-{}", uuid::Uuid::new_v4().simple()))
}

/// A project name must not start with `.` (`.github` → `github`) and needs an
/// alphanumeric character.
fn displayable(name: &str) -> String {
    let trimmed = name.trim_start_matches('.');
    if trimmed.chars().any(|c| c.is_alphanumeric()) {
        trimmed.to_string()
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
    fn names_avoid_settings_files_already_in_use() {
        let identity = normalize("git@github.com:acme/tool.git").unwrap();
        let taken = |names: &[&str]| names.iter().map(|n| sanitize_stem(n)).collect();
        assert_eq!(first_free_name(&identity, &taken(&[])), "tool");
        assert_eq!(
            first_free_name(&identity, &taken(&["Tool", "tool"])),
            "acme-tool"
        );
        assert_eq!(
            first_free_name(&identity, &taken(&["tool", "acme-tool"])),
            "tool-2"
        );
        let nested = normalize("gitlab.com/g/sub/tool").unwrap();
        assert_eq!(first_free_name(&nested, &taken(&["tool"])), "g-sub-tool");
        let dotted = normalize("github.com/acme/.github").unwrap();
        assert_eq!(first_free_name(&dotted, &taken(&[])), "github");
    }

    #[tokio::test]
    async fn destinations_are_cloned_into_registered_or_refused() {
        let root = tempfile::tempdir().unwrap();
        let identity = normalize("github.com/acme/tool").unwrap();
        let plan = |dir: &Path| {
            let dir = dir.to_path_buf();
            let identity = identity.clone();
            async move { inspect(&dir, &identity).await.unwrap() }
        };

        assert_eq!(
            plan(&root.path().join("missing")).await,
            Ok(DestinationPlan::Clone)
        );
        let empty = root.path().join("empty");
        std::fs::create_dir(&empty).unwrap();
        assert_eq!(plan(&empty).await, Ok(DestinationPlan::Clone));

        let files = root.path().join("files");
        std::fs::create_dir(&files).unwrap();
        std::fs::write(files.join("x"), "x").unwrap();
        assert_eq!(
            plan(&files).await.unwrap_err().detail,
            Some(CloneErrorDetail::NotEmpty)
        );

        let same = root.path().join("same");
        std::fs::create_dir(&same).unwrap();
        git(&same, &["init", "-q"]);
        git(
            &same,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/acme/tool.git",
            ],
        );
        assert_eq!(plan(&same).await, Ok(DestinationPlan::Register));

        git(
            &same,
            &[
                "remote",
                "set-url",
                "origin",
                "https://github.com/acme/other.git",
            ],
        );
        assert_eq!(
            plan(&same).await.unwrap_err().code,
            CloneErrorCode::DestinationConflict
        );
    }
}
