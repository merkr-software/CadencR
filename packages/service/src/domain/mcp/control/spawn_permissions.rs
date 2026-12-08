//! The permission mode a spawned session starts in: the one requested, its
//! provider's default when none is, or with `permission_mode: "inherit"` the
//! caller's own. A lead that works without permission prompts can hand that
//! to its workers explicitly; the default stays the provider's own.

use super::scope::SessionScope;
use super::spawn_resolve::{codex_permission_mode_for_spawn, SpawnRuntimeSelection};
use super::spawn_session::SpawnSessionRequest;
use super::trimmed_optional;
use crate::app_state::AppState;
use crate::error::AppError;

/// The `permission_mode` value that copies the caller's permission settings.
pub(super) const INHERIT: &str = "inherit";

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct SpawnPermissions {
    pub(super) permission_mode: Option<String>,
    pub(super) codex_permission_mode: Option<String>,
}

pub(super) async fn resolve_spawn_permissions(
    state: &AppState,
    source: &SessionScope,
    runtime: &SpawnRuntimeSelection,
    body: &SpawnSessionRequest,
) -> Result<SpawnPermissions, AppError> {
    let requested = trimmed_optional(body.permission_mode.as_deref());
    if requested.as_deref() != Some(INHERIT) {
        return Ok(SpawnPermissions {
            permission_mode: requested,
            codex_permission_mode: codex_permission_mode_for_spawn(state, runtime, body).await?,
        });
    }
    let caller = caller_permissions(state, source.session_id, &runtime.effective_provider).await?;
    let codex_permission_mode = match caller.codex_permission_mode {
        Some(mode) => Some(mode),
        None => codex_permission_mode_for_spawn(state, runtime, body).await?,
    };
    Ok(SpawnPermissions {
        permission_mode: caller.permission_mode,
        codex_permission_mode,
    })
}

/// The caller's stored modes when it runs `provider`. Another provider's
/// modes mean nothing to this one, so the child then starts at its default.
async fn caller_permissions(
    state: &AppState,
    session_id: i64,
    provider: &str,
) -> Result<SpawnPermissions, AppError> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT runtime_provider, permission_mode, codex_permission_mode
         FROM agent_sessions WHERE id = ?",
    )
    .bind(session_id)
    .fetch_optional(&state.read_pool)
    .await?;
    Ok(row
        .filter(|(caller_provider, _, _)| caller_provider.as_deref() == Some(provider))
        .map(
            |(_, permission_mode, codex_permission_mode)| SpawnPermissions {
                permission_mode,
                codex_permission_mode,
            },
        )
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn state_with_caller(provider: &str, mode: Option<&str>) -> AppState {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        crate::shared::migrate::run_migrations(
            &crate::shared::migrate::MigrationContext::pool_only(&pool),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (2, 1, 'Lead')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, agent_type, status, runtime_provider, permission_mode)
             VALUES (3, 2, 'session', 'running', ?, ?)",
        )
        .bind(provider)
        .bind(mode)
        .execute(&pool)
        .await
        .unwrap();
        AppState::with_pool(pool)
    }

    #[tokio::test]
    async fn the_caller_modes_are_copied_only_for_its_own_provider() {
        let state = state_with_caller("claude_code", Some("bypassPermissions")).await;

        let same = caller_permissions(&state, 3, "claude_code").await.unwrap();
        assert_eq!(same.permission_mode.as_deref(), Some("bypassPermissions"));
        let other = caller_permissions(&state, 3, "codex_cli").await.unwrap();
        assert_eq!(other, SpawnPermissions::default());
        let missing = caller_permissions(&state, 99, "claude_code").await.unwrap();
        assert_eq!(missing, SpawnPermissions::default());
    }
}
