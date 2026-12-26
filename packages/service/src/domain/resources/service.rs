use crate::domain::ports::repository::unambiguous_worktree_dirs;
use crate::domain::ports::{scan, service::process_roots};
use crate::domain::terminal::state::TerminalState;
use crate::error::AppError;
use crate::shared::process_table::session_id;

use super::attribution::{orphans, owners, Orphan, ProcessOwners};
use super::models::FeatureResources;
use super::repository::{archived_worktree_dirs, conversations};

/// Every conversation that runs something, with each of its live processes.
/// One deleted since the measure has no name left and is not listed.
pub async fn feature_resources(state: &TerminalState) -> Result<Vec<FeatureResources>, AppError> {
    let report = state
        .resource_monitor
        .report(|| process_owners(state))
        .await?;
    let ids: Vec<i64> = report.keys().copied().collect();
    let mut named = conversations(&state.read_pool, &ids).await?;
    Ok(report
        .into_iter()
        .filter_map(|(feature_id, processes)| {
            let conversation = named.remove(&feature_id)?;
            Some(FeatureResources {
                feature_id,
                title: conversation.title,
                project_id: conversation.project_id,
                project_name: conversation.project_name,
                runtime_provider: conversation.runtime_provider,
                processes,
            })
        })
        .collect())
}

async fn process_owners(state: &TerminalState) -> Result<ProcessOwners, AppError> {
    let service_pid = std::process::id() as i32;
    let parents = scan::parent_map()
        .await
        .map_err(|error| AppError::internal(format!("Failed to list processes: {error}")))?;
    let roots = process_roots(state).await;
    let mut feature_dirs = unambiguous_worktree_dirs(&state.read_pool).await?;
    let orphan_pids = orphans(&parents, service_pid);
    let mut cwds = scan::cwd_map(&orphan_pids).await.map_err(|error| {
        AppError::internal(format!("Failed to resolve process directories: {error}"))
    })?;
    let used = cwds.values().map(String::as_str);
    feature_dirs.extend(archived_worktree_dirs(&state.read_pool, used).await?);
    let orphans: Vec<Orphan> = orphan_pids
        .into_iter()
        .map(|pid| Orphan {
            pid,
            session: session_id(pid),
            cwd: cwds.remove(&pid),
        })
        .collect();
    Ok(owners(
        &parents,
        &roots,
        &orphans,
        &feature_dirs,
        service_pid,
    ))
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use std::process::Command;

    use super::*;
    use crate::domain::resources::models::ResourceSource;
    use crate::shared::test_db::migrated_pool;

    #[tokio::test]
    async fn a_process_left_in_an_archived_worktree_is_still_listed() {
        let worktree = tempfile::tempdir().unwrap();
        // The shell exits, which leaves an orphan running in the worktree.
        let shell = Command::new("sh")
            .args(["-c", "sleep 30 >/dev/null 2>&1 & echo $!"])
            .current_dir(&worktree)
            .output()
            .unwrap();
        let pid = String::from_utf8(shell.stdout).unwrap().trim().to_string();
        let pool = migrated_pool().await;
        for statement in [
            "INSERT INTO projects (id, name, path) VALUES (1, 'web', '/repo')",
            "INSERT INTO features (id, project_id, title, status) VALUES (5, 1, 'Old', 'archived')",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO feature_settings (feature_id, key, value) VALUES (5, 'worktree_path', ?)",
        )
        .bind(worktree.path().canonicalize().unwrap().to_str().unwrap())
        .execute(&pool)
        .await
        .unwrap();

        let measured = feature_resources(&TerminalState::quiet(pool)).await;
        Command::new("kill").arg(&pid).status().unwrap();

        let measured = measured.unwrap();
        assert_eq!(measured.len(), 1);
        assert_eq!(measured[0].title, "Old");
        let processes: Vec<_> = measured[0]
            .processes
            .iter()
            .map(|process| {
                (
                    process.pid.to_string(),
                    process.name.as_str(),
                    process.source,
                )
            })
            .collect();
        assert_eq!(processes, [(pid, "sleep", ResourceSource::Detached)]);
    }
}
