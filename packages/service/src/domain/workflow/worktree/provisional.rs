//! A new worktree made ahead of a conversation's first prompt (its prewarm),
//! on a provisional branch named after the conversation id. It is recorded on
//! the conversation only when the first prompt adopts it; an unused one is
//! removed, with its branch, only when nothing changed in it since.
//!
//! Each one leaves a marker file until it is recorded or removed, so the next
//! start removes the ones a stop or a crash left behind (see
//! [`sweep_provisional_markers`]).

mod head_check;
mod inventory;

pub use head_check::head_state_is;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tracing::{error, info, warn};

use crate::domain::git::worktree_context::resolve_source_git_root;
use crate::domain::git::{commands, feature_dir};
use crate::domain::workflow::ws_sender::WsSender;
use crate::shared::discard::cleanup;
use crate::shared::git_cli::{
    git_ref_resolves_background, run_git, run_git_background, run_git_safe_refs,
};
use crate::shared::worktree_paths::compute_worktree_path;

use super::db::lookup_project;
use super::envelope::send_envelope;
use super::{new_branch, persist_and_announce, InitialSetupStep};

#[derive(Debug, Serialize, Deserialize)]
pub struct ProvisionalWorktree {
    feature_id: i64,
    branch: String,
    /// Where the agent runs: the selected project folder inside the worktree.
    session_cwd: PathBuf,
    worktree_root: PathBuf,
    source_root: PathBuf,
    target_branch: Option<String>,
    /// Branch tip and [`inventory`] right after creation (provider config
    /// copies included): it is removed only if both are unchanged. A marker
    /// written before the inventory existed has none, so it is kept.
    tip: String,
    #[serde(default)]
    inventory: Vec<String>,
    /// Starts at which removing it failed: kept for the next, reported once
    /// they pile up.
    #[serde(default)]
    failed_sweeps: u32,
    /// The project's [`head_state`] it was forked from.
    source_state: String,
    #[serde(skip)]
    marker: PathBuf,
}

impl ProvisionalWorktree {
    pub fn feature_id(&self) -> i64 {
        self.feature_id
    }

    pub fn session_cwd(&self) -> &Path {
        &self.session_cwd
    }

    pub fn branch(&self) -> &str {
        &self.branch
    }

    /// Whether this worktree is still in place (nothing removed it since) and
    /// the project still at the commit and branch it was forked from: a first
    /// prompt otherwise gets a worktree of its own. The worktree check reads
    /// its Git links only, never the project's whole worktree list.
    pub async fn still_current(&self) -> Result<bool, String> {
        let (in_place, unmoved) = tokio::join!(
            feature_dir::require_linked_checkout(&self.session_cwd, &self.worktree_root),
            head_state_is(&self.source_root, &self.source_state),
        );
        match in_place {
            Ok(_) => unmoved,
            Err(error) if feature_dir::is_worktree_unavailable(&error) => Ok(false),
            Err(error) => Err(error.to_string()),
        }
    }
}

/// Where the markers of provisional worktrees live.
pub fn provisional_markers_dir() -> Result<PathBuf, String> {
    Ok(crate::shared::app_paths::data_dir()?.join("provisional-worktrees"))
}

/// The commit and branch (`HEAD` when detached) checked out in `dir`.
pub async fn head_state(dir: &Path) -> Result<String, String> {
    run_git_background(&["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], dir)
        .await
        .map_err(|error| format!("reading the checked-out branch: {error}"))
}

/// Create the worktree a `New` first prompt would, on the branch the current
/// (default) title derives, forked from the project's current branch, and
/// leave its marker in `markers`.
pub async fn create_provisional(
    read_pool: &SqlitePool,
    feature_id: i64,
    project_id: i64,
    markers: &Path,
) -> Result<ProvisionalWorktree, String> {
    let (project_dir, project_name) = lookup_project(read_pool, project_id).await?;
    let branch = new_branch::derive_branch_name(read_pool, feature_id, project_id).await?;
    let path = compute_worktree_path(&project_name, &branch).await?;
    let source_root = resolve_source_git_root(Path::new(&project_dir)).await?;
    let source_state = head_state(&source_root).await?;
    let made = async {
        let (context, target_branch) =
            new_branch::create_branch_worktree(&project_dir, &branch, path.clone(), None).await?;
        let made = ProvisionalWorktree {
            feature_id,
            branch: branch.clone(),
            tip: head(&context.worktree_root).await?,
            inventory: inventory::inventory(&context.worktree_root).await?,
            failed_sweeps: 0,
            session_cwd: context.session_cwd,
            worktree_root: context.worktree_root,
            source_root: context.source_root,
            target_branch,
            source_state: source_state.clone(),
            marker: markers.join(marker_name(Path::new(&path))),
        };
        write_marker(&made)?;
        Ok::<_, String>(made)
    }
    .await;
    if let Err(error) = &made {
        // Recorded nowhere: nothing but this creation can have used it.
        let fork = source_state.lines().next().unwrap_or_default();
        if let Err(cleanup) =
            remove_with_branch(&source_root, Path::new(&path), &branch, fork).await
        {
            return Err(format!("{error} (and removing its worktree: {cleanup})"));
        }
    }
    made
}

/// Record `worktree` on its conversation, exactly as provisioning a new
/// worktree would have, and return the agent's cwd in it. On failure it is
/// handed back, recorded nowhere, for the caller to discard once nothing
/// runs in it.
pub async fn adopt_provisional(
    write_pool: &SqlitePool,
    worktree: ProvisionalWorktree,
    ws_sender: &WsSender,
) -> Result<PathBuf, (String, ProvisionalWorktree)> {
    let recorded = persist_and_announce(
        write_pool,
        worktree.feature_id,
        &worktree.session_cwd.to_string_lossy(),
        &worktree.branch,
        worktree.target_branch.as_deref(),
        InitialSetupStep::Created,
        ws_sender,
    )
    .await;
    if let Err(error) = recorded {
        send_envelope(
            ws_sender,
            "workflow",
            "worktree.setup_error",
            serde_json::json!({ "feature_id": worktree.feature_id, "error": error }),
        );
        return Err((error, worktree));
    }
    // A marker left behind is dropped by the next start: the worktree is recorded.
    cleanup(
        remove_marker(&worktree.marker),
        "provisional worktree marker",
    );
    Ok(worktree.session_cwd)
}

/// Remove an unused provisional worktree and its branch. Returns `false`, and
/// leaves both, when anything changed in them since their creation: this never
/// deletes anyone's work. On an error both stay, and its marker too.
pub async fn discard_provisional(worktree: ProvisionalWorktree) -> Result<bool, String> {
    let root = &worktree.worktree_root;
    // Removed from outside: nothing is left in it to keep, only its branch
    // (deleted only while still at its fork point) and Git's registration.
    let in_place = exists(root).await?;
    if !in_place && !exists(root.parent().unwrap_or(root)).await? {
        // Its whole folder is gone: an unmounted volume, not a removal.
        return Err(format!("the folder of {} is unavailable", root.display()));
    }
    let unchanged = !in_place
        || (head(root).await? == worktree.tip
            && inventory::unchanged(root, &worktree.inventory).await?);
    if unchanged {
        remove_with_branch(
            &worktree.source_root,
            &worktree.worktree_root,
            &worktree.branch,
            &worktree.tip,
        )
        .await?;
    }
    remove_marker(&worktree.marker)?;
    Ok(unchanged)
}

/// Discard, in the background, the provisional worktrees whose markers are in
/// `markers` now: a stop or a crash left them unrecorded. Listed before any
/// client connects, so none is still in use.
pub fn sweep_provisional_markers(read_pool: SqlitePool, markers: PathBuf) {
    let entries = match std::fs::read_dir(&markers) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            warn!(%error, dir = %markers.display(), "could not list provisional worktrees left by the last run");
            return;
        }
    };
    let leftovers: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    tokio::spawn(async move {
        for marker in leftovers {
            match discard_leftover(&read_pool, &marker).await {
                Ok(outcome) => {
                    info!(marker = %marker.display(), outcome, "provisional worktree left by the last run")
                }
                Err(error) => keep_for_next_start(&marker, &error),
            }
        }
    });
}

/// Failures that stop repeating after a few starts are recoverable (a volume
/// mounted late, a busy Git lock); past this many in a row, it is reported.
const SWEEPS_BEFORE_REPORT: u32 = 3;

/// A leftover could not be discarded: its marker stays, so the next start
/// tries again instead of losing track of the worktree.
fn keep_for_next_start(marker: &Path, failure: &str) {
    let counted = read_marker(marker).and_then(|mut worktree| {
        worktree.failed_sweeps += 1;
        write_marker(&worktree).map(|()| worktree.failed_sweeps)
    });
    match counted {
        Ok(failed) if failed < SWEEPS_BEFORE_REPORT => {
            warn!(marker = %marker.display(), error = %failure, failed, "could not discard a provisional worktree left by the last run; retrying at the next start")
        }
        Ok(failed) => {
            error!(marker = %marker.display(), error = %failure, failed, "a provisional worktree left by an earlier run keeps failing to be discarded; it stays on disk")
        }
        Err(count) => {
            error!(marker = %marker.display(), error = %failure, %count, "could not discard a provisional worktree left by the last run, nor count the failure")
        }
    }
}

fn read_marker(marker: &Path) -> Result<ProvisionalWorktree, String> {
    let text = std::fs::read_to_string(marker)
        .map_err(|error| format!("reading {}: {error}", marker.display()))?;
    let mut worktree: ProvisionalWorktree = serde_json::from_str(&text)
        .map_err(|error| format!("reading {}: {error}", marker.display()))?;
    worktree.marker = marker.to_path_buf();
    Ok(worktree)
}

async fn discard_leftover(read_pool: &SqlitePool, marker: &Path) -> Result<&'static str, String> {
    let worktree = read_marker(marker)?;
    let recorded = super::get_setting(read_pool, worktree.feature_id, "worktree_path")
        .await
        .map_err(|error| error.to_string())?;
    if recorded.as_deref() == Some(&*worktree.session_cwd.to_string_lossy()) {
        remove_marker(marker)?;
        return Ok("recorded");
    }
    Ok(match discard_provisional(worktree).await? {
        true => "removed",
        false => "kept: it changed",
    })
}

fn marker_name(worktree_root: &Path) -> String {
    let name = worktree_root
        .file_name()
        .map_or_else(|| "worktree".into(), |name| name.to_string_lossy());
    format!("{name}.json")
}

fn write_marker(worktree: &ProvisionalWorktree) -> Result<(), String> {
    let text = serde_json::to_string(worktree).map_err(|error| error.to_string())?;
    if let Some(dir) = worktree.marker.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|error| format!("creating {}: {error}", dir.display()))?;
    }
    std::fs::write(&worktree.marker, text)
        .map_err(|error| format!("writing {}: {error}", worktree.marker.display()))
}

fn remove_marker(marker: &Path) -> Result<(), String> {
    match std::fs::remove_file(marker) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("removing {}: {error}", marker.display())),
    }
}

/// Remove the worktree at `root`, then `branch` if it is still at `tip`. Forced
/// past the files its creation left, so called only once nothing else can be
/// there: right after a failed creation, or with its inventory found unchanged.
async fn remove_with_branch(
    source_root: &Path,
    root: &Path,
    branch: &str,
    tip: &str,
) -> Result<(), String> {
    commands::remove_worktree(source_root, root, true)
        .await
        .map_err(|error| format!("git worktree remove failed: {error}"))?;
    let branch_ref = format!("refs/heads/{branch}");
    let exists = git_ref_resolves_background(&branch_ref, source_root)
        .await
        .map_err(|error| error.to_string())?;
    // Never created, or already gone.
    if !exists {
        return Ok(());
    }
    let branch_tip = run_git(&["rev-parse", &branch_ref], source_root)
        .await
        .map_err(|error| error.to_string())?;
    if branch_tip.trim() == tip {
        run_git_safe_refs(&["branch"], &["-D"], &[branch], source_root)
            .await
            .map_err(|error| format!("git branch -D failed: {error}"))?;
    }
    Ok(())
}

async fn head(root: &Path) -> Result<String, String> {
    run_git(&["rev-parse", "HEAD"], root)
        .await
        .map(|tip| tip.trim().to_string())
        .map_err(|error| error.to_string())
}

async fn exists(path: &Path) -> Result<bool, String> {
    tokio::fs::try_exists(path)
        .await
        .map_err(|error| format!("could not check {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{
        discard_leftover, discard_provisional, head_state, inventory, keep_for_next_start,
        read_marker, write_marker, ProvisionalWorktree,
    };
    use crate::shared::git_cli::run_git;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    async fn git(dir: &Path, args: &[&str]) -> String {
        run_git(args, dir).await.expect("git")
    }

    /// A provisional worktree of conversation 1 in `dir/volume/wt`, with its
    /// marker, in a project that ignores `.env` and `*.local.json`.
    async fn provisional(dir: &Path) -> ProvisionalWorktree {
        let (repo, root) = (dir.join("repo"), dir.join("volume").join("wt"));
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).await;
        std::fs::write(repo.join(".gitignore"), ".env\n*.local.json\n").unwrap();
        git(&repo, &["add", ".gitignore"]).await;
        git(
            &repo,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "-m",
                "init",
            ],
        )
        .await;
        let root_str = root.to_string_lossy().into_owned();
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "feature/feature-1-abcd",
                &root_str,
            ],
        )
        .await;
        // Provider config copies made at creation, one untracked, one ignored.
        std::fs::write(root.join("settings.json"), "{}").unwrap();
        std::fs::write(root.join("settings.local.json"), "{}").unwrap();
        let worktree = ProvisionalWorktree {
            feature_id: 1,
            branch: "feature/feature-1-abcd".to_string(),
            session_cwd: root.clone(),
            worktree_root: root.clone(),
            source_root: repo.clone(),
            target_branch: Some("main".to_string()),
            tip: git(&root, &["rev-parse", "HEAD"]).await.trim().to_string(),
            inventory: inventory::inventory(&root).await.unwrap(),
            failed_sweeps: 0,
            source_state: head_state(&repo).await.unwrap(),
            marker: dir.join("markers").join("wt.json"),
        };
        write_marker(&worktree).unwrap();
        worktree
    }

    async fn feature_branches(repo: &Path) -> String {
        git(repo, &["branch", "--list", "feature/*"]).await
    }

    #[tokio::test]
    async fn an_unchanged_provisional_worktree_goes_with_its_branch_and_marker() {
        let dir = tempfile::tempdir().unwrap();
        let worktree = provisional(dir.path()).await;
        let marker = worktree.marker.clone();
        assert!(worktree.still_current().await.unwrap());

        assert!(discard_provisional(worktree).await.unwrap());
        assert!(!dir.path().join("volume").join("wt").exists());
        assert!(!marker.exists());
        let branches = feature_branches(&dir.path().join("repo")).await;
        assert!(branches.trim().is_empty(), "{branches}");
    }

    #[tokio::test]
    async fn a_provisional_worktree_with_any_change_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let worktree = provisional(dir.path()).await;
        let root = dir.path().join("volume").join("wt");
        std::fs::write(root.join("notes.md"), "work").unwrap();

        assert!(!discard_provisional(worktree).await.unwrap());
        assert!(root.join("notes.md").exists());
        let branches = feature_branches(&dir.path().join("repo")).await;
        assert!(branches.contains("feature/feature-1-abcd"));
    }

    /// Files Git ignores are the user's too: an added `.env`, or a config copy
    /// edited in place (its status line unchanged), keeps the worktree.
    #[tokio::test]
    async fn ignored_or_edited_files_keep_the_provisional_worktree() {
        for change in [
            (".env", "SECRET=1"),
            ("settings.local.json", "{\"edited\":1}"),
            ("settings.json", "{\"edited\":1}"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let worktree = provisional(dir.path()).await;
            let marker = worktree.marker.clone();
            let file = dir.path().join("volume").join("wt").join(change.0);
            std::fs::write(&file, change.1).unwrap();

            assert!(!discard_provisional(worktree).await.unwrap(), "{change:?}");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), change.1);
            assert!(!marker.exists());
            let branches = feature_branches(&dir.path().join("repo")).await;
            assert!(branches.contains("feature/feature-1-abcd"));
        }
    }

    /// A marker written before inventories existed proves nothing: kept.
    #[tokio::test]
    async fn a_worktree_without_an_inventory_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let mut worktree = provisional(dir.path()).await;
        worktree.inventory.clear();

        assert!(!discard_provisional(worktree).await.unwrap());
        assert!(dir.path().join("volume").join("wt").exists());
    }

    /// A worktree whose folder is unavailable at a start (its volume not
    /// mounted yet) keeps its marker: a later start removes it.
    #[tokio::test]
    async fn an_unavailable_leftover_keeps_its_marker_for_the_next_start() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let marker = provisional(dir.path()).await.marker;
        let (volume, away) = (dir.path().join("volume"), dir.path().join("away"));
        std::fs::rename(&volume, &away).unwrap();

        let error = discard_leftover(&pool, &marker).await.unwrap_err();
        keep_for_next_start(&marker, &error);
        assert_eq!(read_marker(&marker).unwrap().failed_sweeps, 1);

        std::fs::rename(&away, &volume).unwrap();
        assert_eq!(discard_leftover(&pool, &marker).await.unwrap(), "removed");
        assert!(!volume.join("wt").exists() && !marker.exists());
    }

    #[tokio::test]
    async fn a_project_that_moved_on_needs_a_fresh_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let worktree = provisional(dir.path()).await;
        git(&dir.path().join("repo"), &["checkout", "-q", "-b", "other"]).await;

        assert!(!worktree.still_current().await.unwrap());
    }

    #[tokio::test]
    async fn a_provisional_worktree_deleted_from_outside_leaves_no_branch() {
        let dir = tempfile::tempdir().unwrap();
        let worktree = provisional(dir.path()).await;
        let marker = worktree.marker.clone();
        std::fs::remove_dir_all(dir.path().join("volume").join("wt")).unwrap();

        assert!(discard_provisional(worktree).await.unwrap());
        assert!(!marker.exists());
        let repo = dir.path().join("repo");
        let branches = feature_branches(&repo).await;
        assert!(branches.trim().is_empty(), "{branches}");
        let listed = git(&repo, &["worktree", "list", "--porcelain"]).await;
        assert!(!listed.contains("wt\n"), "{listed}");
    }

    #[tokio::test]
    async fn a_provisional_worktree_removed_since_is_not_adopted() {
        let dir = tempfile::tempdir().unwrap();
        let worktree = provisional(dir.path()).await;
        let root = worktree.worktree_root.to_str().unwrap().to_owned();
        git(
            &dir.path().join("repo"),
            &["worktree", "remove", "--force", &root],
        )
        .await;

        assert!(!worktree.still_current().await.unwrap());
    }

    /// The next start removes what a stop or crash left unrecorded, and only
    /// drops the marker of one the first prompt recorded.
    #[tokio::test]
    async fn leftovers_are_discarded_unless_recorded() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'QA', '/tmp/qa');
             INSERT INTO features (id, project_id, title) VALUES (1, 1, 'Session 1');",
        )
        .execute(&pool)
        .await
        .unwrap();

        let unused = tempfile::tempdir().unwrap();
        let marker = provisional(unused.path()).await.marker;
        assert_eq!(discard_leftover(&pool, &marker).await.unwrap(), "removed");
        assert!(!unused.path().join("volume").join("wt").exists() && !marker.exists());

        let recorded = tempfile::tempdir().unwrap();
        let worktree = provisional(recorded.path()).await;
        let cwd = worktree.session_cwd.to_string_lossy().into_owned();
        crate::domain::workflow::worktree::set_setting(&pool, 1, "worktree_path", &cwd)
            .await
            .unwrap();
        assert_eq!(
            discard_leftover(&pool, &worktree.marker).await.unwrap(),
            "recorded"
        );
        assert!(recorded.path().join("volume").join("wt").exists() && !worktree.marker.exists());
    }
}
