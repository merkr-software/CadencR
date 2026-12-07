//! A new worktree is created before the conversation is named, on a
//! provisional branch `{prefix}feature-{id}-{hex}`, so the first prompt never
//! waits for the naming model. Once named, the branch takes the name:
//! `{prefix}{title slug}-{hex}` (`git branch -m`; the folder keeps its name,
//! the live agent's cwd is untouched). Only the branch the first prompt just
//! recorded is renamed, and only while nothing tracks it upstream; a failure
//! keeps the provisional name and warns the conversation.

use std::path::Path;

use axum::extract::ws::Message;
use sqlx::SqlitePool;
use tracing::{info, warn};

use crate::app_state::AppState;
use crate::domain::features::title::is_default_title;
use crate::domain::git::linked_branches::repository as linked_branches;
use crate::domain::git::repository::get_feature_title;
use crate::domain::workflow::worktree;
use crate::domain::workflow::ws_sender::{send_feature_updated_envelope, WsSender};
use crate::domain::ws_session::protocol::{SessionWarningPayload, WsEnvelope, WsSessionEvent};
use crate::shared::discard::IgnoreClosed;
use crate::shared::git_cli::{run_git_background, run_git_safe_refs};

/// Rename `provisional`, the worktree branch the conversation's first prompt
/// recorded, after the conversation's title.
pub(in crate::domain::ws_session) async fn rename_provisional_branch(
    app_state: &AppState,
    sender: &WsSender,
    feature_id: i64,
    provisional: &str,
) {
    match try_rename(app_state, feature_id, provisional).await {
        Ok(Some(to)) => {
            info!(feature_id, from = provisional, %to, "renamed the provisional worktree branch");
            send_feature_updated_envelope(sender, feature_id, &["settings"]);
            crate::domain::git::linked_branches::refresh_after_change(app_state, feature_id).await;
        }
        Ok(None) => {}
        // The branch keeps a working name; nothing blocks on the rename.
        Err(error) => {
            warn!(feature_id, %error, "could not rename the provisional worktree branch");
            warn_conversation(sender, &error);
        }
    }
}

async fn try_rename(
    app_state: &AppState,
    feature_id: i64,
    from: &str,
) -> Result<Option<String>, String> {
    let pool = &app_state.read_pool;
    let setting = |key| worktree::get_setting(pool, feature_id, key);
    let recorded = setting("worktree_branch")
        .await
        .map_err(|e| e.to_string())?;
    let path = setting("worktree_path").await.map_err(|e| e.to_string())?;
    let (Some(path), true) = (path, recorded.as_deref() == Some(from)) else {
        // Replaced meanwhile (another worktree, or the user's own branch).
        return Ok(None);
    };
    let title = get_feature_title(pool, feature_id)
        .await
        .map_err(|error| format!("reading the conversation title: {error}"))?;
    let Some(title) = title.filter(|title| !is_default_title(title)) else {
        return Ok(None);
    };
    let project_id = worktree::get_project_id_for_feature(pool, feature_id).await?;
    let prefix = worktree::branch_prefix(pool, project_id).await?;
    let Some(to) = worktree::named_from_provisional(from, &prefix, feature_id, &title) else {
        return Ok(None);
    };
    let cwd = Path::new(&path);
    if tracks_upstream(cwd, from).await? {
        info!(
            feature_id,
            branch = from,
            "kept the provisional branch name: it was pushed"
        );
        return Ok(None);
    }
    run_git_safe_refs(&["branch"], &["-m"], &[from, &to], cwd)
        .await
        .map_err(|error| format!("git branch -m failed: {error}"))?;
    if let Err(error) = record_rename(&app_state.write_pool, feature_id, from, &to).await {
        // Record and checkout must agree: a merge reads the recorded branch.
        return match run_git_safe_refs(&["branch"], &["-m"], &[&to, from], cwd).await {
            Ok(_) => Err(error),
            Err(undo) => Err(format!(
                "{error}; the branch is now {to} but the conversation still records {from} \
                 (restoring the name failed: {undo})"
            )),
        };
    }
    Ok(Some(to))
}

/// Whether `branch` has an upstream: a pushed branch keeps its name.
async fn tracks_upstream(cwd: &Path, branch: &str) -> Result<bool, String> {
    let branch_ref = format!("refs/heads/{branch}");
    let upstream = run_git_background(&["for-each-ref", "--format=%(upstream)", &branch_ref], cwd)
        .await
        .map_err(|error| format!("reading the branch's upstream: {error}"))?;
    Ok(!upstream.trim().is_empty())
}

/// Point the conversation's records at the renamed branch, or change nothing.
async fn record_rename(
    pool: &SqlitePool,
    feature_id: i64,
    from: &str,
    to: &str,
) -> Result<(), String> {
    let db = |error: sqlx::Error| format!("recording the branch rename: {error}");
    let mut tx = pool.begin().await.map_err(db)?;
    let recorded = sqlx::query(
        "UPDATE feature_settings SET value = ? WHERE feature_id = ? AND key = 'worktree_branch' AND value = ?",
    )
    .bind(to)
    .bind(feature_id)
    .bind(from)
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    if recorded.rows_affected() == 0 {
        return Err("the recorded worktree branch changed meanwhile".to_string());
    }
    // Branches seen checked out are keyed by name: follow the rename.
    linked_branches::rename(&mut tx, feature_id, from, to)
        .await
        .map_err(|error| format!("recording the branch rename: {error}"))?;
    tx.commit().await.map_err(db)
}

fn warn_conversation(sender: &WsSender, error: &str) {
    let event = WsSessionEvent::Warning(SessionWarningPayload {
        code: "WORKTREE_BRANCH_RENAME_FAILED".into(),
        message: format!("The worktree branch keeps its provisional name: {error}"),
        auto_name_reason: None,
    });
    match WsEnvelope::session_event(&event) {
        Ok(envelope) => sender
            .send(Message::Text(String::from(envelope).into()))
            .ignore_closed(),
        Err(serialize) => warn!(%serialize, "could not serialize the branch rename warning"),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{record_rename, tracks_upstream};
    use crate::domain::workflow::worktree;
    use crate::shared::git_cli::run_git;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    #[tokio::test]
    async fn a_pushed_branch_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let git = |args: &'static [&'static str]| {
            let dir = dir.path().to_path_buf();
            async move { run_git(args, &dir).await.expect("git") }
        };
        git(&["init", "-q", "-b", "feature/feature-1-ab3f"]).await;
        git(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "init",
        ])
        .await;
        let cwd = Path::new(dir.path());
        assert!(!tracks_upstream(cwd, "feature/feature-1-ab3f")
            .await
            .unwrap());
        // What `git push -u origin <branch>` leaves.
        git(&[
            "remote",
            "add",
            "origin",
            "https://example.invalid/repo.git",
        ])
        .await;
        git(&["config", "branch.feature/feature-1-ab3f.remote", "origin"]).await;
        git(&[
            "config",
            "branch.feature/feature-1-ab3f.merge",
            "refs/heads/feature/feature-1-ab3f",
        ])
        .await;
        assert!(tracks_upstream(cwd, "feature/feature-1-ab3f")
            .await
            .unwrap());
    }

    #[tokio::test]
    async fn the_rename_moves_the_record_and_the_seen_branches_together() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (12, 1, 'Docs')")
            .execute(&pool)
            .await
            .unwrap();
        let from = "feature/feature-12-ab3f";
        worktree::set_setting(&pool, 12, "worktree_branch", from)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO feature_branches (feature_id, branch, origin) VALUES (12, ?, 'checked_out')",
        )
        .bind(from)
        .execute(&pool)
        .await
        .unwrap();

        record_rename(&pool, 12, from, "feature/docs-ab3f")
            .await
            .unwrap();

        let recorded = worktree::get_setting(&pool, 12, "worktree_branch")
            .await
            .unwrap();
        assert_eq!(recorded.as_deref(), Some("feature/docs-ab3f"));
        let seen: Vec<String> =
            sqlx::query_scalar("SELECT branch FROM feature_branches WHERE feature_id = 12")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(seen, vec!["feature/docs-ab3f".to_string()]);

        // A record changed meanwhile is left alone.
        assert!(record_rename(&pool, 12, from, "feature/other-ab3f")
            .await
            .is_err());
    }
}
