use std::collections::HashMap;

use crate::error::AppError;
use crate::state::TerminalState;
use crate::terminal::activity::live_shell_pids_by_feature;
use cadencr_agents::provider_processes::ProviderProcessScan;

use super::attribution::{attribute, resolve, ProcessRoots};
use super::candidates::candidate_pids;
use super::models::{FeaturePorts, PortSource};
use super::repository;
use super::scan::{self, PORT_SCAN_TIMEOUT, PORT_SCAN_TOOL_MISSING};

/// Ports currently held by every feature's own processes.
pub async fn feature_ports(state: &TerminalState) -> Result<Vec<FeaturePorts>, AppError> {
    state.port_scan.get_or_refresh(|| scan_now(state)).await
}

/// Read the cheap signals for every process first (parents, live roots,
/// working directories), and list sockets only for the processes they can
/// attribute: none at all, the common case at rest, means no `lsof`.
async fn scan_now(state: &TerminalState) -> Result<Vec<FeaturePorts>, AppError> {
    let service_pid = std::process::id() as i32;
    let provider_processes = ProviderProcessScan::begin();
    let parents = scan::parent_map()
        .await
        .map_err(|error| scan_error("Failed to inspect listening processes", error))?;
    let roots = process_roots(state).await;
    let feature_dirs = repository::unambiguous_worktree_dirs(&state.read_pool).await?;
    let cwds = if feature_dirs.is_empty() {
        HashMap::new()
    } else {
        let pids: Vec<i32> = parents.keys().copied().collect();
        scan::cwd_map(&pids)
            .await
            .map_err(|error| scan_error("Failed to resolve process directories", error))?
    };
    let candidates = candidate_pids(&parents, &roots, &cwds, &feature_dirs, service_pid);
    let sockets = scan::listening_sockets(&candidates)
        .await
        .map_err(|error| scan_error("Failed to inspect listening processes", error))?;
    if sockets.is_empty() {
        return Ok(Vec::new());
    }
    let provider_processes = provider_processes.finish();
    let resolved = resolve(&sockets, &parents, &roots, &provider_processes, service_pid);
    Ok(attribute(resolved, &cwds, &feature_dirs))
}

/// A missing `lsof` is an install problem the user can fix, so it gets a
/// stable code and an actionable message; a timeout gets its own retryable
/// code; anything else stays internal.
#[track_caller]
fn scan_error(context: &str, error: anyhow::Error) -> AppError {
    if let Some(timeout) = error.downcast_ref::<scan::ScanTimeout>() {
        return AppError::coded(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            PORT_SCAN_TIMEOUT,
            format!("{context}: {timeout}. Ports will be checked again shortly."),
        );
    }
    match error.downcast_ref::<scan::MissingTool>() {
        Some(missing) => AppError::coded(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            PORT_SCAN_TOOL_MISSING,
            format!(
                "{missing}. Install `{}` with your package manager (for example \
                 `sudo apt install {0}`, `sudo dnf install {0}` or `sudo pacman -S {0}`) \
                 to see the servers your features are running.",
                missing.program
            ),
        ),
        None => AppError::internal(format!("{context}: {error}")),
    }
}

/// Every pid that names a feature outright. Terminals are registered last so a
/// shell keeps its own feature even when an agent started it — the terminal is
/// the more specific claim.
pub(crate) async fn process_roots(state: &TerminalState) -> ProcessRoots {
    let mut roots: ProcessRoots = state
        .active_turns
        .agent_process_owners()
        .await
        .into_iter()
        .map(|(pid, feature_id)| (pid, (feature_id, PortSource::Agent)))
        .collect();
    for (pid, feature_id) in live_shell_pids_by_feature(&state.pty_manager) {
        roots.insert(pid, (feature_id, PortSource::Terminal));
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn the_shell_of_a_terminal_names_its_conversation() {
        let _guard = crate::shared::test_env::async_env_lock().lock().await;
        let _shell = crate::shared::test_env::EnvVarGuard::set("SHELL", "/bin/sh");
        let state = TerminalState::quiet(crate::shared::test_db::migrated_pool().await);
        let terminals = &state.pty_manager;
        let id = terminals
            .open_terminal(7, &std::env::temp_dir(), None)
            .await;
        let shell = terminals.terminals.get(&id).unwrap().clone();

        let roots = process_roots(&state).await;
        terminals.kill_all();

        let pid = shell.shell_process_group_leader.unwrap();
        assert_eq!(
            roots,
            ProcessRoots::from([(pid, (7, PortSource::Terminal))])
        );
    }

    #[test]
    fn missing_tool_maps_to_an_actionable_coded_error() {
        let error = anyhow::Error::from(scan::MissingTool {
            program: "lsof".into(),
        });
        match scan_error("ctx", error) {
            AppError::Coded { code, message, .. } => {
                assert_eq!(code, "PORT_SCAN_TOOL_MISSING");
                assert!(message.contains("sudo apt install lsof"), "{message}");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn a_scan_timeout_maps_to_a_retryable_coded_error() {
        let error = anyhow::Error::from(scan::ScanTimeout {
            program: "lsof".into(),
        });
        match scan_error("ctx", error) {
            AppError::Coded { status, code, .. } => {
                assert_eq!(code, PORT_SCAN_TIMEOUT);
                assert_eq!(status, axum::http::StatusCode::SERVICE_UNAVAILABLE);
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn other_scan_failures_stay_internal() {
        let error = scan_error("ctx", anyhow::anyhow!("boom"));
        assert!(matches!(error, AppError::Internal(message) if message == "ctx: boom"));
    }
}
