//! A conversation another machine's composer starts here (`POST
//! /api/features` with `launch_branch`): what its first prompt will make is
//! checked as for a launch handed over or queued
//! ([`refuse_unplaceable`]), before the conversation exists, so a refusal
//! leaves neither a conversation nor a worktree here.

use std::path::Path;

use serde::Deserialize;
use sqlx::SqlitePool;
use utoipa::ToSchema;

use super::launch_key;
use super::models::{CreateFeatureRequest, CreateFeatureResponse};
use crate::domain::projects::repository::get_project;
use crate::domain::workflow::worktree::launch_preflight::{
    refuse_unplaceable, LaunchPlacement, LaunchProject,
};
use crate::error::AppError;
use crate::shared::worktree_paths::default_worktrees_root;

/// What the first prompt of a conversation started from another machine
/// makes here. Nothing is fetched for it: a base must already be a commit
/// here, or a branch of exactly one of the project's remotes.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LaunchBranch {
    /// The project's folder, on its branch or one checked out there first.
    ProjectFolder,
    /// A new branch in the project's folder, forked from `base` or `HEAD`.
    ProjectBranch {
        #[serde(default)]
        base: Option<String>,
    },
    /// A new worktree on a new branch, forked from `base` or `HEAD`.
    NewWorktree {
        #[serde(default)]
        base: Option<String>,
    },
    /// The worktree of `reuse_branch` (`worktree_mode: "reuse"`).
    BranchWorktree,
}

/// Check a conversation asked with `launch_branch` before it is made: the
/// conversation its launch key already made, answered again, or a refusal
/// with the launch codes of `docs/MESH.md` when its first prompt cannot be
/// made here. `reuse_branch` is the request's validated one. `None`: go on.
pub(super) async fn check_composer_launch(
    pool: &SqlitePool,
    request: &CreateFeatureRequest,
    reuse_branch: Option<&str>,
) -> Result<Option<CreateFeatureResponse>, AppError> {
    let Some(launch) = &request.launch_branch else {
        return Ok(None);
    };
    // A repeat whose answer was lost finds its conversation, even when what
    // that conversation made changed what can be made here since.
    if let Some(raw) = request.launch_key.as_deref() {
        let key = launch_key::parse(raw)?;
        if let Some(made) = launch_key::made_in(pool, &key, request.project_id).await? {
            return Ok(Some(made));
        }
    }
    let placement = placement(launch, reuse_branch)?;
    let project = get_project(pool, request.project_id).await?;
    let here = LaunchProject {
        name: &project.name,
        path: Path::new(&project.path),
    };
    refuse_unplaceable(here, placement, default_worktrees_root).await?;
    Ok(None)
}

fn placement<'a>(
    launch: &'a LaunchBranch,
    reuse_branch: Option<&'a str>,
) -> Result<LaunchPlacement<'a>, AppError> {
    Ok(match launch {
        LaunchBranch::ProjectFolder => LaunchPlacement::ProjectFolder,
        // As the first prompt's `new_project_branch`, which takes it as sent.
        LaunchBranch::ProjectBranch { base } => LaunchPlacement::ProjectBranch {
            base: base.as_deref(),
        },
        // As the worktree's stored base: trimmed, and blank means `HEAD`.
        LaunchBranch::NewWorktree { base } => LaunchPlacement::NewWorktree {
            base: base
                .as_deref()
                .map(str::trim)
                .filter(|base| !base.is_empty()),
        },
        LaunchBranch::BranchWorktree => LaunchPlacement::BranchWorktree {
            branch: reuse_branch.ok_or_else(|| {
                AppError::BadRequest(
                    "launch_branch \"branch_worktree\" needs worktree_mode \"reuse\" and its \
                     reuse_branch"
                        .into(),
                )
            })?,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(value: serde_json::Value) -> LaunchBranch {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn each_launch_branch_maps_to_what_its_first_prompt_makes() {
        use serde_json::json;
        let folder = parse(json!({ "kind": "project_folder" }));
        assert_eq!(
            placement(&folder, None).unwrap(),
            LaunchPlacement::ProjectFolder
        );
        let fork = parse(json!({ "kind": "project_branch", "base": "main" }));
        assert_eq!(
            placement(&fork, None).unwrap(),
            LaunchPlacement::ProjectBranch { base: Some("main") }
        );
        // A worktree's base is stored trimmed, and a blank one forks HEAD.
        let blank = parse(json!({ "kind": "new_worktree", "base": " " }));
        assert_eq!(
            placement(&blank, None).unwrap(),
            LaunchPlacement::NewWorktree { base: None }
        );
        let padded = parse(json!({ "kind": "new_worktree", "base": " main " }));
        assert_eq!(
            placement(&padded, None).unwrap(),
            LaunchPlacement::NewWorktree { base: Some("main") }
        );
        let head = parse(json!({ "kind": "new_worktree" }));
        assert_eq!(
            placement(&head, None).unwrap(),
            LaunchPlacement::NewWorktree { base: None }
        );
        let reuse = parse(json!({ "kind": "branch_worktree" }));
        assert_eq!(
            placement(&reuse, Some("feat/x")).unwrap(),
            LaunchPlacement::BranchWorktree { branch: "feat/x" }
        );
        assert_eq!(placement(&reuse, None).unwrap_err().code(), "BAD_REQUEST");
    }
}
