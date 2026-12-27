//! What Git says of a session's checkout.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio::sync::OnceCell;

use crate::domain::git::commands::ChangedPath;
use crate::domain::git::service::{
    branch_changed_paths, resolve_feature_branch, uncommitted_paths, FeatureGitDir,
};
use crate::domain::git::workflow_service::resolve_target_branch;
use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;

/// The uncommitted files of each checkout of one request: sessions of a
/// fan-out often share one, and listing them walks the whole tree.
#[derive(Default)]
pub(super) struct Listings(Mutex<HashMap<PathBuf, Arc<OnceCell<Vec<ChangedPath>>>>>);

impl Listings {
    async fn uncommitted(&self, dir: &FeatureGitDir) -> Result<Vec<ChangedPath>, AppError> {
        let listing = {
            let mut listings = self.0.lock().unwrap_or_else(|held| held.into_inner());
            Arc::clone(listings.entry(dir.root.clone()).or_default())
        };
        let files = listing.get_or_try_init(|| uncommitted_paths(dir)).await?;
        Ok(files.clone())
    }
}

/// What could be read, beside the first error: a target branch that is gone
/// says nothing against the uncommitted files.
#[derive(Default)]
pub(super) struct GitChanges {
    pub(super) branch: Option<String>,
    pub(super) target_branch: Option<String>,
    pub(super) uncommitted: Vec<ChangedPath>,
    pub(super) committed: Vec<ChangedPath>,
    pub(super) error: Option<AppError>,
}

/// `with_commits`: also what the branch committed since its target.
pub(super) async fn read_git(
    state: &McpControlContext,
    listings: &Listings,
    feature_id: i64,
    dir: &FeatureGitDir,
    with_commits: bool,
) -> GitChanges {
    let mut changes = GitChanges::default();
    if let Err(error) = fill(&mut changes, state, listings, feature_id, dir, with_commits).await {
        changes.error = Some(error);
    }
    changes
}

async fn fill(
    changes: &mut GitChanges,
    state: &McpControlContext,
    listings: &Listings,
    feature_id: i64,
    dir: &FeatureGitDir,
    with_commits: bool,
) -> Result<(), AppError> {
    changes.branch = resolve_feature_branch(&state.read_pool, feature_id, &dir.root).await?;
    changes.uncommitted = listings.uncommitted(dir).await?;
    if !with_commits {
        return Ok(());
    }
    let target_branch = resolve_target_branch(&state.projects.git, feature_id, &dir.root).await?;
    changes.target_branch = Some(target_branch.clone());
    changes.committed = branch_changed_paths(dir, &target_branch).await?;
    Ok(())
}
