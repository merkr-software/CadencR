//! Resolve controls outside the cell lock, then verify the exact target before
//! allowing a change. A pending session may have moved to another worktree or
//! provider, or acquired its own live mapping while discovery was running.

use tokio::sync::{MappedMutexGuard, MutexGuard};

use super::detached_runtime::LIVE_SWITCH_ATTEMPTS;
use super::{SdkHandle, SdkSessions};
use crate::domain::agents::adapter::RuntimeCapabilities;
use crate::domain::agents::runtime_adapter;
use crate::domain::ws_session::protocol::SessionErrorPayload;

fn failure(code: &str, message: impl Into<String>) -> SessionErrorPayload {
    SessionErrorPayload {
        code: code.into(),
        message: message.into(),
        ..Default::default()
    }
}

pub(in crate::domain::ws_session) async fn lock_with_capabilities(
    sessions: &SdkSessions,
    id: i64,
) -> Result<(MappedMutexGuard<'_, SdkHandle>, RuntimeCapabilities), SessionErrorPayload> {
    let missing = || failure("SESSION_NOT_FOUND", "Session not found");
    for _ in 0..LIVE_SWITCH_ATTEMPTS {
        let (identity, provider, cwd, query) = {
            let sessions = sessions.lock().await;
            let handle = sessions.get(&id).ok_or_else(missing)?;
            (
                handle.identity.clone(),
                handle.runtime_provider.clone(),
                handle.config.cwd.clone(),
                handle.state.active_query(),
            )
        };
        let adapter = runtime_adapter(&provider);
        let capabilities = match (&query, adapter) {
            (Some(query), adapter) => Ok(query
                .read()
                .await
                .session_capabilities()
                .cloned()
                .or_else(|| adapter.map(|a| a.provider_capabilities()))
                .unwrap_or_default()),
            (None, Some(adapter)) => adapter.workspace_capabilities(&cwd).await,
            (None, None) => Ok(RuntimeCapabilities::default()),
        };
        let handle = MutexGuard::try_map(sessions.lock().await, |map| map.get_mut(&id))
            .map_err(|_| missing())?;
        if handle.identity.same_instance(&identity)
            && handle.runtime_provider == provider
            && handle.config.cwd == cwd
            && handle.state.runs(query.as_ref())
        {
            return Ok((
                handle,
                capabilities.map_err(|error| {
                    failure("PROVIDER_MODE_DISCOVERY_FAILED", error.to_string())
                })?,
            ));
        }
    }
    Err(failure(
        "SESSION_CONFIG_CHANGED",
        "Session changed while resolving its controls; retry the change",
    ))
}
