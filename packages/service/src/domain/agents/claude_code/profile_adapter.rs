use std::collections::HashMap;

use crate::domain::agents::adapter::{LocalProfileSource, ResolvedRuntimeProfile, RuntimeError};
use crate::domain::agents::profile_read_error;
use crate::domain::agents::runtime::{ProviderProfileEntry, ProviderProfilesResponse};

pub struct ClaudeProfiles;

pub fn profile_env(
    selection: Option<&str>,
) -> Result<Option<HashMap<String, String>>, RuntimeError> {
    super::profiles::resolve_profile_env_by_name(selection)
        .map(|(_, env)| env)
        .map_err(profile_read_error)
}

impl LocalProfileSource for ClaudeProfiles {
    fn active_id(&self) -> Result<Option<String>, RuntimeError> {
        super::profiles::get_active_profile_name()
            .map(Some)
            .map_err(profile_read_error)
    }

    fn catalog(&self) -> Result<ProviderProfilesResponse, RuntimeError> {
        let default_profile = super::profiles::DEFAULT_PROFILE_NAME.to_string();
        let (stored, active_profile) =
            super::profiles::list_with_active().map_err(profile_read_error)?;
        let mut profiles = vec![ProviderProfileEntry {
            id: default_profile.clone(),
            label: "Default".to_string(),
            description: None,
            is_default: true,
        }];
        profiles.extend(stored.into_iter().map(|profile| ProviderProfileEntry {
            label: profile.name.clone(),
            id: profile.name,
            description: None,
            is_default: false,
        }));
        Ok(ProviderProfilesResponse {
            provider: super::PROVIDER_ID.to_string(),
            active_profile,
            default_profile,
            profiles,
        })
    }

    fn resolve(&self, selection: Option<&str>) -> Result<ResolvedRuntimeProfile, RuntimeError> {
        let (identity, env) =
            super::profiles::resolve_profile_env_by_name(selection).map_err(profile_read_error)?;
        let env = env.unwrap_or_default();
        let mut revision_parts = env.iter().collect::<Vec<_>>();
        revision_parts.sort_unstable_by_key(|(left, _)| *left);
        let revision_source = revision_parts
            .into_iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect::<Vec<_>>()
            .join("\0");
        let revision = crate::shared::file_digest::sha256_hex(revision_source.as_bytes());
        Ok(ResolvedRuntimeProfile {
            identity,
            revision,
            env,
            env_unset: Vec::new(),
            state_identity: None,
        })
    }
}
