//! The permission mode a spawned session starts in: the one requested, its
//! provider's default when none is, or with `permission_mode: "inherit"` the
//! caller's own. A lead that works without permission prompts can hand that
//! to its workers explicitly; an agent-initiated spawn may never escalate into
//! `bypassPermissions` or `fullAccess` from a lower-privilege session.

use axum::http::StatusCode;

use super::scope::SessionScope;
use super::spawn_resolve::{
    codex_mode_is_full_access, codex_permission_mode_for_spawn, SpawnRuntimeSelection,
    TargetProject,
};
use super::spawn_session::SpawnSessionRequest;
use super::trimmed_optional;
use crate::error::AppError;
use crate::state::McpControlContext;
use cadencr_agents::adapter::{
    access_mode_wire, parse_access_mode_wire, ReadOnlyGuarantee, RuntimeAccessMode,
    RuntimePermissionMode,
};
use cadencr_agents::permission_modes::{parse_permission_mode_wire, permission_mode_wire};
use cadencr_agents::providers::bypass_permission_opt_in;

/// The `permission_mode` value that copies the caller's permission settings.
pub(super) const INHERIT: &str = "inherit";

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct SpawnPermissions {
    pub(super) permission_mode: Option<String>,
    pub(super) codex_permission_mode: Option<String>,
    /// Set for a `read_only` spawn: what holds the session to reading.
    pub(super) read_only: Option<ReadOnlyGuarantee>,
}

#[derive(Debug, Default)]
struct CallerSessionModes {
    provider: Option<String>,
    permission_mode: Option<String>,
    codex_permission_mode: Option<String>,
}

impl CallerSessionModes {
    /// Whether the calling session effectively runs without approval gates.
    ///
    /// `agent_sessions.permission_mode` has a historical SQLite `DEFAULT
    /// 'bypassPermissions'` (0001_baseline.sql), so a missing `runtime_provider`,
    /// an access-mode provider whose `codex_permission_mode` is not `fullAccess`,
    /// or a bypass-opt-in provider whose opt-in is disabled must never count as
    /// unrestricted.
    async fn has_unrestricted_access(
        &self,
        state: &McpControlContext,
        source: &SessionScope,
    ) -> Result<bool, AppError> {
        let Some(provider) = self.provider.as_deref() else {
            return Ok(false);
        };
        let access_is_full = self
            .codex_permission_mode
            .as_deref()
            .and_then(parse_access_mode_wire)
            == Some(RuntimeAccessMode::FullAccess);
        let Some(adapter) = cadencr_agents::runtime_adapter(provider) else {
            return Ok(access_is_full);
        };
        let caps = adapter.provider_capabilities();
        if caps.supports_access_mode(&RuntimeAccessMode::FullAccess) {
            return Ok(access_is_full);
        }
        if access_is_full {
            return Ok(true);
        }
        let mode_is_bypass = self
            .permission_mode
            .as_deref()
            .and_then(parse_permission_mode_wire)
            == Some(RuntimePermissionMode::BypassPermissions);
        if !mode_is_bypass {
            return Ok(false);
        }
        let bypass_opt_in = bypass_permission_opt_in(
            &*adapter,
            &state.read_pool,
            Some(source.feature_id),
            Some(source.project_id),
        )
        .await?;
        Ok(bypass_opt_in != Some(false))
    }

    fn inherited_for_provider(self, provider: &str) -> SpawnPermissions {
        if self.provider.as_deref() != Some(provider) {
            return SpawnPermissions::default();
        }
        SpawnPermissions {
            permission_mode: self.permission_mode,
            codex_permission_mode: self.codex_permission_mode,
            read_only: None,
        }
    }
}

pub(super) async fn resolve_spawn_permissions(
    state: &McpControlContext,
    source: &SessionScope,
    target_project: &TargetProject,
    runtime: &SpawnRuntimeSelection,
    body: &SpawnSessionRequest,
) -> Result<SpawnPermissions, AppError> {
    if body.read_only == Some(true) {
        return read_only_permissions(target_project, runtime, body).await;
    }
    let requested = trimmed_optional(body.permission_mode.as_deref());
    let caller = caller_session_modes(state, source.session_id).await?;
    let caller_unrestricted = caller.has_unrestricted_access(state, source).await?;

    if requested.as_deref() != Some(INHERIT) {
        let codex =
            codex_permission_mode_for_spawn(state, runtime, body.codex_permission_mode.as_deref())
                .await?;
        if !body.user_initiated {
            reject_agent_escalation(
                requested.as_deref(),
                codex.escalates_above_default,
                caller_unrestricted,
            )?;
        }
        return Ok(SpawnPermissions {
            permission_mode: requested,
            codex_permission_mode: codex.mode,
            read_only: None,
        });
    }

    let inherited = caller.inherited_for_provider(&runtime.effective_provider);
    let codex_permission_mode = match inherited.codex_permission_mode {
        Some(mode) => Some(mode),
        None => {
            let codex = codex_permission_mode_for_spawn(
                state,
                runtime,
                body.codex_permission_mode.as_deref(),
            )
            .await?;
            if !body.user_initiated {
                reject_agent_escalation(None, codex.escalates_above_default, caller_unrestricted)?;
            }
            codex.mode
        }
    };
    Ok(SpawnPermissions {
        permission_mode: inherited.permission_mode,
        codex_permission_mode,
        read_only: None,
    })
}

/// The provider's own read-only mode, as its workspace offers it. The access
/// mode is pinned to the default: a full access configured for every session
/// would otherwise lift the sandbox of this one.
async fn read_only_permissions(
    target_project: &TargetProject,
    runtime: &SpawnRuntimeSelection,
    body: &SpawnSessionRequest,
) -> Result<SpawnPermissions, AppError> {
    let modes = [&body.permission_mode, &body.codex_permission_mode];
    if modes
        .iter()
        .any(|mode| trimmed_optional(mode.as_deref()).is_some())
    {
        return Err(AppError::BadRequest(
            "read_only picks the permission mode itself: leave out permission_mode and \
             codex_permission_mode"
                .to_string(),
        ));
    }
    let capabilities = runtime
        .adapter
        .workspace_capabilities(std::path::Path::new(&target_project.path))
        .await
        .map_err(|error| AppError::BadRequest(error.to_string()))?;
    Ok(SpawnPermissions {
        permission_mode: capabilities
            .read_only_mode()
            .map(|mode| permission_mode_wire(&mode)),
        codex_permission_mode: capabilities
            .supports_access_mode(&RuntimeAccessMode::Default)
            .then(|| access_mode_wire(&RuntimeAccessMode::Default).to_string()),
        read_only: Some(capabilities.read_only_guarantee()),
    })
}

/// Preflight the provider's bypass-permissions opt-in before creating the
/// conversation, rejecting `bypassPermissions` when the opt-in is disabled.
pub(super) async fn enforce_bypass_permission_opt_in(
    state: &McpControlContext,
    target_project_id: i64,
    runtime: &SpawnRuntimeSelection,
    permissions: &SpawnPermissions,
) -> Result<(), AppError> {
    let allow_bypass = bypass_permission_opt_in(
        &*runtime.adapter,
        &state.read_pool,
        None,
        Some(target_project_id),
    )
    .await?;
    let requests_bypass = permissions
        .permission_mode
        .as_deref()
        .and_then(parse_permission_mode_wire)
        == Some(RuntimePermissionMode::BypassPermissions);
    if allow_bypass == Some(false) && requests_bypass {
        return Err(AppError::Coded {
            status: StatusCode::FORBIDDEN,
            code: "BYPASS_PERMISSIONS_DISABLED",
            message: "bypassPermissions is disabled in workspace or project settings.".to_string(),
        });
    }
    Ok(())
}

/// An agent's spawn on another machine is refused what a local one would be.
/// That machine cannot see who asked, and this one does not know that
/// machine's configured default, so an explicit `bypassPermissions` or Codex
/// `fullAccess` is always refused for a restricted caller.
pub(super) async fn reject_peer_escalation(
    state: &McpControlContext,
    source: &SessionScope,
    body: &SpawnSessionRequest,
) -> Result<(), AppError> {
    if body.user_initiated {
        return Ok(());
    }
    let requested = trimmed_optional(body.permission_mode.as_deref());
    let codex_escalates = match trimmed_optional(body.codex_permission_mode.as_deref()) {
        Some(mode) => codex_mode_is_full_access(&mode)?,
        None => false,
    };
    let caller = caller_session_modes(state, source.session_id).await?;
    let caller_unrestricted = caller.has_unrestricted_access(state, source).await?;
    reject_agent_escalation(requested.as_deref(), codex_escalates, caller_unrestricted)
}

fn reject_agent_escalation(
    requested_permission_mode: Option<&str>,
    codex_escalates_above_default: bool,
    caller_unrestricted: bool,
) -> Result<(), AppError> {
    if caller_unrestricted {
        return Ok(());
    }
    let requests_bypass = requested_permission_mode.and_then(parse_permission_mode_wire)
        == Some(RuntimePermissionMode::BypassPermissions);
    if requests_bypass {
        return Err(AppError::Coded {
            status: StatusCode::FORBIDDEN,
            code: "SPAWN_PRIVILEGE_ESCALATION",
            message: "A session cannot spawn a child in bypassPermissions unless it already holds full access."
                .to_string(),
        });
    }
    if codex_escalates_above_default {
        return Err(AppError::Coded {
            status: StatusCode::FORBIDDEN,
            code: "SPAWN_PRIVILEGE_ESCALATION",
            message: "A session cannot spawn a child in fullAccess unless it already holds full access or fullAccess is the configured default."
                .to_string(),
        });
    }
    Ok(())
}

/// The caller's stored modes when it runs `provider`. Another provider's
/// modes mean nothing to this one, so the child then starts at its default.
async fn caller_session_modes(
    state: &McpControlContext,
    session_id: i64,
) -> Result<CallerSessionModes, AppError> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT runtime_provider, permission_mode, codex_permission_mode
         FROM agent_sessions WHERE id = ?",
    )
    .bind(session_id)
    .fetch_optional(&state.read_pool)
    .await?;
    Ok(row
        .map(
            |(provider, permission_mode, codex_permission_mode)| CallerSessionModes {
                provider,
                permission_mode,
                codex_permission_mode,
            },
        )
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn state_with_caller(
        provider: &str,
        mode: Option<&str>,
        access_mode: Option<&str>,
    ) -> McpControlContext {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO features (id, project_id, title) VALUES (2, 1, 'Lead')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, agent_type, status, runtime_provider, permission_mode, codex_permission_mode)
             VALUES (3, 2, 'session', 'running', ?, ?, ?)",
        )
        .bind(provider)
        .bind(mode)
        .bind(access_mode.unwrap_or("default"))
        .execute(&pool)
        .await
        .unwrap();
        McpControlContext::quiet(pool)
    }

    #[tokio::test]
    async fn the_caller_modes_are_copied_only_for_its_own_provider() {
        let state = state_with_caller("claude_code", Some("bypassPermissions"), None).await;

        let same = caller_session_modes(&state, 3)
            .await
            .unwrap()
            .inherited_for_provider("claude_code");
        assert_eq!(same.permission_mode.as_deref(), Some("bypassPermissions"));
        let other = caller_session_modes(&state, 3)
            .await
            .unwrap()
            .inherited_for_provider("codex_cli");
        assert_eq!(other, SpawnPermissions::default());
        let missing = caller_session_modes(&state, 99)
            .await
            .unwrap()
            .inherited_for_provider("claude_code");
        assert_eq!(missing, SpawnPermissions::default());
    }

    async fn read_only_spawn(
        provider: &str,
        body: serde_json::Value,
    ) -> Result<SpawnPermissions, AppError> {
        let project = TargetProject {
            id: 1,
            name: "p".to_string(),
            path: std::env::temp_dir().display().to_string(),
        };
        let runtime = SpawnRuntimeSelection {
            model: None,
            thinking_level: None,
            effective_provider: provider.to_string(),
            adapter: cadencr_agents::runtime_adapter(provider).unwrap(),
            profile: None,
        };
        read_only_permissions(&project, &runtime, &serde_json::from_value(body).unwrap()).await
    }

    #[tokio::test]
    async fn a_read_only_spawn_takes_the_strictest_mode_its_provider_has() {
        let body = serde_json::json!({ "source_feature_id": 2, "source_session_id": 3, "read_only": true });
        assert_eq!(
            read_only_spawn("codex_cli", body.clone()).await.unwrap(),
            SpawnPermissions {
                permission_mode: Some("ask".to_string()),
                codex_permission_mode: Some("default".to_string()),
                read_only: Some(ReadOnlyGuarantee::Sandbox),
            }
        );
        assert_eq!(
            read_only_spawn("claude_code", body).await.unwrap(),
            SpawnPermissions {
                permission_mode: Some("plan".to_string()),
                codex_permission_mode: None,
                read_only: Some(ReadOnlyGuarantee::Mode),
            }
        );
    }

    #[tokio::test]
    async fn a_read_only_spawn_refuses_a_mode_of_its_own() {
        for field in ["permission_mode", "codex_permission_mode"] {
            let mut body = serde_json::json!({ "source_feature_id": 2, "source_session_id": 3, "read_only": true });
            body[field] = "default".into();
            assert!(matches!(
                read_only_spawn("codex_cli", body).await,
                Err(AppError::BadRequest(_))
            ));
        }
    }

    #[test]
    fn agent_escalation_guard_blocks_bypass_and_full_access_from_restricted_callers() {
        assert!(reject_agent_escalation(Some("acceptEdits"), false, false).is_ok());
        assert!(reject_agent_escalation(Some("bypassPermissions"), false, false).is_err());
        assert!(reject_agent_escalation(None, true, false).is_err());
        assert!(reject_agent_escalation(Some("bypassPermissions"), true, true).is_ok());
    }

    /// Another machine cannot tell who asked: the escalation an agent's
    /// spawn would be refused here is refused before it leaves.
    #[tokio::test]
    async fn a_spawn_on_another_machine_cannot_escalate_either() {
        let scope = SessionScope {
            session_id: 3,
            feature_id: 2,
            feature_title: "Lead".to_string(),
            project_id: 1,
            status: "running".to_string(),
            pending_permission: None,
            pending_questions: None,
        };
        let request = |user_initiated: bool| -> SpawnSessionRequest {
            let mut body: SpawnSessionRequest = serde_json::from_value(serde_json::json!({
                "source_feature_id": 2,
                "source_session_id": 3,
                "permission_mode": "bypassPermissions",
            }))
            .unwrap();
            body.user_initiated = user_initiated;
            body
        };
        let restricted = state_with_caller("claude_code", Some("auto"), None).await;

        let refused = reject_peer_escalation(&restricted, &scope, &request(false))
            .await
            .unwrap_err();
        assert!(
            matches!(refused, AppError::Coded { code, .. } if code == "SPAWN_PRIVILEGE_ESCALATION"),
            "{refused:?}"
        );
        assert!(reject_peer_escalation(&restricted, &scope, &request(true))
            .await
            .is_ok());

        // An explicit Codex fullAccess on another machine is always treated as
        // escalating for a restricted caller, regardless of this machine's
        // local default; an unrestricted caller or an omitted mode passes.
        let codex_restricted =
            state_with_caller("codex_cli", Some("default"), Some("default")).await;
        let codex_full: SpawnSessionRequest = serde_json::from_value(serde_json::json!({
            "source_feature_id": 2,
            "source_session_id": 3,
            "codex_permission_mode": "fullAccess",
        }))
        .unwrap();
        let refused = reject_peer_escalation(&codex_restricted, &scope, &codex_full)
            .await
            .unwrap_err();
        assert!(
            matches!(refused, AppError::Coded { code, .. } if code == "SPAWN_PRIVILEGE_ESCALATION"),
            "{refused:?}"
        );
        let codex_default: SpawnSessionRequest = serde_json::from_value(serde_json::json!({
            "source_feature_id": 2,
            "source_session_id": 3,
        }))
        .unwrap();
        assert!(
            reject_peer_escalation(&codex_restricted, &scope, &codex_default)
                .await
                .is_ok()
        );
        let codex_unrestricted =
            state_with_caller("codex_cli", Some("default"), Some("fullAccess")).await;
        assert!(
            reject_peer_escalation(&codex_unrestricted, &scope, &codex_full)
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn caller_unrestricted_detects_bypass_and_full_access() {
        let scope = SessionScope {
            session_id: 3,
            feature_id: 2,
            feature_title: "Lead".to_string(),
            project_id: 1,
            status: "running".to_string(),
            pending_permission: None,
            pending_questions: None,
        };

        let auto = state_with_caller("claude_code", Some("auto"), None).await;
        assert!(!caller_session_modes(&auto, 3)
            .await
            .unwrap()
            .has_unrestricted_access(&auto, &scope)
            .await
            .unwrap());

        // Claude bypassPermissions requires the scoped opt-in setting to be enabled.
        let bypass_disabled =
            state_with_caller("claude_code", Some("bypassPermissions"), None).await;
        sqlx::query(
            "INSERT INTO feature_settings (feature_id, key, value)
             VALUES (2, 'claude_bypass_permissions_enabled', 'false')",
        )
        .execute(&bypass_disabled.write_pool)
        .await
        .unwrap();
        assert!(!caller_session_modes(&bypass_disabled, 3)
            .await
            .unwrap()
            .has_unrestricted_access(&bypass_disabled, &scope)
            .await
            .unwrap());

        let bypass_enabled =
            state_with_caller("claude_code", Some("bypassPermissions"), None).await;
        sqlx::query(
            "INSERT INTO feature_settings (feature_id, key, value)
             VALUES (2, 'claude_bypass_permissions_enabled', 'true')",
        )
        .execute(&bypass_enabled.write_pool)
        .await
        .unwrap();
        assert!(caller_session_modes(&bypass_enabled, 3)
            .await
            .unwrap()
            .has_unrestricted_access(&bypass_enabled, &scope)
            .await
            .unwrap());

        // Codex ignores the historical SQLite default on permission_mode and checks codex_permission_mode.
        let codex_default_bypass_col =
            state_with_caller("codex_cli", Some("bypassPermissions"), Some("autoReview")).await;
        assert!(!caller_session_modes(&codex_default_bypass_col, 3)
            .await
            .unwrap()
            .has_unrestricted_access(&codex_default_bypass_col, &scope)
            .await
            .unwrap());

        let full = state_with_caller("codex_cli", Some("default"), Some("fullAccess")).await;
        assert!(caller_session_modes(&full, 3)
            .await
            .unwrap()
            .has_unrestricted_access(&full, &scope)
            .await
            .unwrap());
    }
}
