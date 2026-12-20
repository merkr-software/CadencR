use std::collections::HashMap;

use crate::domain::agents::adapter::catalog::{ProviderProfileEntry, ProviderProfilesResponse};
use crate::domain::agents::adapter::{LocalProfileSource, ResolvedRuntimeProfile, RuntimeError};
use crate::domain::agents::profile_read_error;
use crate::domain::agents::providers::CODEX_PROVIDER_ID;

pub(crate) struct CodexProfiles;

impl LocalProfileSource for CodexProfiles {
    fn active_id(&self) -> Result<Option<String>, RuntimeError> {
        super::active_id().map_err(profile_read_error)
    }

    fn catalog(&self) -> Result<ProviderProfilesResponse, RuntimeError> {
        let (profiles, active) = super::list_with_active().map_err(profile_read_error)?;
        let mut entries = vec![ProviderProfileEntry {
            id: "default".to_string(),
            label: "Default Codex home".to_string(),
            description: Some("Uses the user's shared Codex home and config".to_string()),
            is_default: true,
        }];
        entries.extend(profiles.into_iter().map(|profile| ProviderProfileEntry {
            id: profile.id,
            label: profile.name,
            description: None,
            is_default: false,
        }));
        Ok(ProviderProfilesResponse {
            provider: CODEX_PROVIDER_ID.to_string(),
            active_profile: active.unwrap_or_else(|| "default".to_string()),
            default_profile: "default".to_string(),
            profiles: entries,
        })
    }

    /// Selection/catalog preparation is local. Runtime resolution replaces this
    /// storage revision with a fresh fingerprint of Codex's effective config.
    fn resolve(&self, selection: Option<&str>) -> Result<ResolvedRuntimeProfile, RuntimeError> {
        let resolved = if selection == Some("default") {
            None
        } else {
            super::resolve(selection).map_err(profile_read_error)?
        };
        let Some(resolved) = resolved else {
            return Ok(ResolvedRuntimeProfile {
                identity: "default".to_string(),
                revision: "default".to_string(),
                env: HashMap::new(),
                env_unset: Vec::new(),
                state_identity: Some(
                    super::default_home()
                        .map(|home| home.to_string_lossy().into_owned())
                        .unwrap_or_else(|| "unresolved-codex-home".to_string()),
                ),
            });
        };
        let mut env = resolved.profile.env;
        if resolved.profile.config_path.is_some() {
            let home = resolved
                .effective_home
                .as_deref()
                .expect("configured profile home");
            env.insert(
                "CODEX_HOME".to_string(),
                home.to_string_lossy().into_owned(),
            );
        }
        Ok(ResolvedRuntimeProfile {
            identity: resolved.profile.id,
            revision: resolved.revision,
            env,
            env_unset: resolved.profile.env_unset,
            state_identity: Some(
                resolved
                    .effective_home
                    .map(|home| home.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "unresolved-codex-home".to_string()),
            ),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_default_selection_does_not_need_a_running_cli() {
        let profile = CodexProfiles.resolve(Some("default")).unwrap();
        assert_eq!(profile.identity, "default");
        assert_eq!(profile.revision, "default");
        assert!(profile.env.is_empty());
        assert!(profile.env_unset.is_empty());
        assert!(profile.state_identity.is_some());
    }
}
