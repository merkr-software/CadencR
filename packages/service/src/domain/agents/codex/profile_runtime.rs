use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, SystemTime};

use codex_app_server_sdk_rs::{CodexAppServerClient, CodexModel};
use serde_json::Value;

use super::app_server_failure;
use super::config_fingerprint::fingerprint_effective_config;
use super::revision_cache;
use super::timeouts::{
    with_probe_timeout, with_timeout, FINGERPRINT_MODELS_TIMEOUT, PROBE_TIMEOUT,
};

pub(super) use super::native_config::{
    catalog_with_effective_config, enrich_resume_config, native_effective_config,
};

use super::spawn_options::app_server_spawn_options;
use super::{profiles, PROVIDER_ID};
use crate::domain::agents::adapter::{ResolvedRuntimeProfile, RuntimeError, RuntimeSpawnConfig};
use crate::domain::agents::adapter::{RuntimeConfigOverrides, RuntimeEffectiveConfig};
use crate::domain::agents::profile_read_error;
use crate::domain::agents::runtime::ProviderCatalogEntry;
use crate::domain::agents::runtime::{ProviderProfileEntry, ProviderProfilesResponse};
use crate::shared::keyed_locks::KeyedLocks;

pub(super) async fn probe_models_and_config(
    profile: Option<&ResolvedRuntimeProfile>,
    cwd: &Path,
) -> Result<(Vec<CodexModel>, Value), RuntimeError> {
    let (config, models) = probe_config_and_models(profile, cwd, PROBE_TIMEOUT).await?;
    Ok((models?, config))
}

/// One throwaway app-server's `config/read`, then its `model/list`, whose
/// failure is returned apart: the fingerprint stands on the config alone.
async fn probe_config_and_models(
    profile: Option<&ResolvedRuntimeProfile>,
    cwd: &Path,
    models_timeout: Duration,
) -> Result<(Value, Result<Vec<CodexModel>, RuntimeError>), RuntimeError> {
    let client = CodexAppServerClient::spawn_with_options(app_server_spawn_options(
        profile.map(|profile| profile.env.clone()),
        profile
            .map(|profile| profile.env_unset.clone())
            .unwrap_or_default(),
        Some(cwd.to_path_buf()),
    ))
    .await?;
    let secrets = app_server_failure::secrets(profile.map(|profile| &profile.env));
    let result = async {
        client.initialize_with_timeout(PROBE_TIMEOUT).await?;
        let config = with_probe_timeout("Codex config/read", client.config_read(cwd))
            .await
            .map_err(|error| app_server_failure::config_unreadable(error, &secrets))?;
        let models = with_timeout(models_timeout, "Codex model/list", client.model_list()).await;
        Ok::<_, RuntimeError>((config, models))
    }
    .await;
    client.shutdown().await;
    let explain = |error| app_server_failure::explain(&client, error, &secrets);
    let (config, models) = result.map_err(explain)?;
    Ok((config, models.map_err(explain)))
}

pub(super) async fn resolved_effective_config(
    selection: Option<&str>,
    cwd: &Path,
    overrides: &RuntimeConfigOverrides,
) -> Result<RuntimeEffectiveConfig, RuntimeError> {
    let profile = resolve_profile_for_selection(selection)?;
    // The result is written into the session's runtime config, so a config
    // the user just edited must win: a probe is reused only while no config
    // file changed, and its models only briefly. While the app-server is down,
    // the configuration behind the catalog the picker still shows stands in.
    let probe = match fingerprint(&profile, cwd).await {
        Ok(cached) if cached.age < MODELS_REUSE && cached.probe.models.is_ok() => Ok(cached.probe),
        Ok(_) => probe_fingerprint(&profile, cwd, PROBE_TIMEOUT)
            .await
            .map(|fresh| fresh.probe),
        Err(error) => Err(error),
    };
    let models = probe.and_then(|probe| match &probe.models {
        Ok(models) => Ok((models.clone(), probe)),
        Err(error) => Err(RuntimeError::new(error.clone())),
    });
    match models {
        Ok((models, probe)) => Ok(effective_config_from(&models, &probe.config, overrides)),
        Err(error) => {
            let Some(probe) = super::live_catalog::last_known_probe(&profile, cwd).await else {
                return Err(error);
            };
            tracing::warn!(
                %error,
                "Codex configuration probe failed; resolving from the last known catalog",
            );
            Ok(effective_config_from(
                &probe.models,
                &probe.config,
                overrides,
            ))
        }
    }
}

/// The effective configuration Codex reported (`config_read`), completed from
/// its models, under the user's `overrides`.
fn effective_config_from(
    models: &[CodexModel],
    config_read: &Value,
    overrides: &RuntimeConfigOverrides,
) -> RuntimeEffectiveConfig {
    let mut config = config_read.clone();
    enrich_resume_config(&mut config, models, overrides.model.as_deref());
    let native = native_effective_config(&config);
    RuntimeEffectiveConfig {
        model: overrides.model.clone().or(native.model),
        thinking_effort: overrides.thinking_effort.clone().or(native.thinking_effort),
        fast_mode: overrides
            .fast_mode
            .unwrap_or(native.fast_mode.unwrap_or(false)),
    }
}

/// How long the models a fingerprint probe listed stand in for a fresh
/// `model/list` when resolving the effective configuration. They follow the
/// account and the CLI, which no file stamp tracks, so only a session-opening
/// burst (profile, then effective configuration) shares them.
const MODELS_REUSE: Duration = Duration::from_secs(30);

/// One fingerprint probe per profile and directory at a time: a session
/// resolves its profile and its effective configuration concurrently.
static FINGERPRINT_FLIGHTS: LazyLock<KeyedLocks<revision_cache::RevisionKey>> =
    LazyLock::new(KeyedLocks::default);

/// The fingerprint of `profile`'s effective configuration in `cwd`, and the
/// probe behind it, reused while no config layer file changes.
async fn fingerprint(
    profile: &ResolvedRuntimeProfile,
    cwd: &Path,
) -> Result<revision_cache::Fingerprint, RuntimeError> {
    let key = revision_key(profile, cwd);
    if let Some(cached) = revision_cache::cached(&key) {
        return Ok(cached);
    }
    let flight = FINGERPRINT_FLIGHTS.lock_for(&key).await;
    let _flight = flight.lock().await;
    // A probe that ran while we waited answered for us.
    match revision_cache::cached(&key) {
        Some(cached) => Ok(cached),
        None => probe_fingerprint(profile, cwd, FINGERPRINT_MODELS_TIMEOUT).await,
    }
}

/// One throwaway app-server answers both the runtime fingerprint
/// (`config/read`) and the effective configuration (`model/list` too, given
/// `models_timeout`).
async fn probe_fingerprint(
    profile: &ResolvedRuntimeProfile,
    cwd: &Path,
    models_timeout: Duration,
) -> Result<revision_cache::Fingerprint, RuntimeError> {
    let probe_started = SystemTime::now();
    let (config, models) = probe_config_and_models(Some(profile), cwd, models_timeout).await?;
    // Kept with the probe: the effective configuration surfaces it.
    let models = models.map_err(|error| error.to_string());
    remember_probe(profile, cwd, config, models, probe_started)
}

/// Fingerprint `config` and keep it, with `models`, as `profile`'s probe in
/// `cwd`, read from `probe_started` on.
fn remember_probe(
    profile: &ResolvedRuntimeProfile,
    cwd: &Path,
    mut config: Value,
    models: Result<Vec<CodexModel>, String>,
    probe_started: SystemTime,
) -> Result<revision_cache::Fingerprint, RuntimeError> {
    let revision = fingerprint_effective_config(&profile.revision, &mut config)?;
    let probe = Arc::new(revision_cache::ProfileProbe { config, models });
    let key = revision_key(profile, cwd);
    revision_cache::store(key, revision.clone(), Arc::clone(&probe), probe_started);
    Ok(revision_cache::Fingerprint {
        revision,
        probe,
        age: Duration::ZERO,
    })
}

/// Keep what a session's own app-server read in its folder as the profile
/// probe there: the next resolution in that folder (the first prompt that
/// adopts a runtime prewarmed there, or the next one of a conversation) then
/// skips its throwaway app-server. Not when the first thread in a project made
/// Codex record its trust in the user's config file: that write outdates the
/// probe, and the next resolution reads the folder again. Only when the session
/// runs with exactly the profile's environment, which the probe would use.
pub(super) fn remember_session_probe(
    config: &RuntimeSpawnConfig,
    config_read: &Value,
    models: &[CodexModel],
    read_started: SystemTime,
) {
    // A profile that no longer resolves fails the next resolution itself,
    // which reports it; nothing is kept for it meanwhile.
    let Ok(profile) = resolve_profile_for_selection(config.profile.as_deref()) else {
        return;
    };
    let session_env = config.env.clone().unwrap_or_default();
    if profile.env != session_env || profile.env_unset != config.env_unset {
        return;
    }
    let models = Ok(models.to_vec());
    let config_read = config_read.clone();
    if let Err(error) = remember_probe(&profile, &config.cwd, config_read, models, read_started) {
        // Only serializing the configuration fails: the next resolution's own
        // probe fails the same way, and reports it to the user.
        tracing::warn!(%error, "Codex session configuration not kept as the profile probe");
    }
}

fn revision_key(profile: &ResolvedRuntimeProfile, cwd: &Path) -> revision_cache::RevisionKey {
    revision_cache::RevisionKey::new(&profile.env, &profile.env_unset, cwd, &profile.revision)
}

pub(super) fn profile_catalog() -> Result<ProviderProfilesResponse, RuntimeError> {
    let (profiles, active) = profiles::list_with_active().map_err(profile_read_error)?;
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
        provider: PROVIDER_ID.to_string(),
        active_profile: active.unwrap_or_else(|| "default".to_string()),
        default_profile: "default".to_string(),
        profiles: entries,
    })
}

pub(super) async fn resolve_profile(
    selection: Option<&str>,
    cwd: &Path,
) -> Result<ResolvedRuntimeProfile, RuntimeError> {
    let mut profile = resolve_profile_for_selection(selection)?;
    profile.revision = fingerprint(&profile, cwd).await?.revision;
    Ok(profile)
}

/// Selection/catalog preparation is local. Runtime resolution replaces this
/// storage revision with a fresh fingerprint of Codex's effective config.
pub(super) fn resolve_profile_for_selection(
    selection: Option<&str>,
) -> Result<ResolvedRuntimeProfile, RuntimeError> {
    let resolved = if selection == Some("default") {
        None
    } else {
        profiles::resolve(selection).map_err(profile_read_error)?
    };
    let Some(resolved) = resolved else {
        return Ok(ResolvedRuntimeProfile {
            identity: "default".to_string(),
            revision: "default".to_string(),
            env: HashMap::new(),
            env_unset: Vec::new(),
            state_identity: Some(
                profiles::default_home()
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

/// The catalog of `profile` (none: the active one) in `cwd` (none: no workspace).
pub(super) async fn catalog_for_profile(
    profile: Option<&str>,
    cwd: Option<&Path>,
) -> Result<ProviderCatalogEntry, RuntimeError> {
    let resolved = resolve_profile_for_selection(profile)?;
    Ok(super::live_catalog::profile_catalog(&resolved, cwd).await)
}

#[cfg(test)]
mod tests {
    use super::{effective_config_from, resolve_profile_for_selection};
    use crate::domain::agents::adapter::RuntimeConfigOverrides;
    use codex_app_server_sdk_rs::CodexModel;
    use serde_json::json;

    #[test]
    fn native_default_selection_does_not_need_a_running_cli() {
        let profile = resolve_profile_for_selection(Some("default")).unwrap();
        assert_eq!(profile.identity, "default");
        assert_eq!(profile.revision, "default");
        assert!(profile.env.is_empty());
        assert!(profile.env_unset.is_empty());
        assert!(profile.state_identity.is_some());
    }

    #[test]
    fn the_effective_config_completes_the_reported_one_from_the_models() {
        let models = vec![CodexModel {
            id: "gpt-default".to_string(),
            label: "GPT".to_string(),
            description: None,
            supported_efforts: vec!["low".to_string(), "high".to_string()],
            default_effort: Some("high".to_string()),
            service_tiers: vec![],
            context_window: None,
            is_default: true,
        }];
        let config = json!({"config": {"service_tier": "priority"}});

        let native = effective_config_from(&models, &config, &RuntimeConfigOverrides::default());
        assert_eq!(native.model.as_deref(), Some("gpt-default"));
        assert_eq!(native.thinking_effort.as_deref(), Some("high"));
        assert!(native.fast_mode);
        assert_eq!(
            config,
            json!({"config": {"service_tier": "priority"}}),
            "the cached config stays as read"
        );

        let overridden = effective_config_from(
            &models,
            &config,
            &RuntimeConfigOverrides {
                model: Some("gpt-picked".to_string()),
                thinking_effort: Some("low".to_string()),
                fast_mode: Some(false),
            },
        );
        assert_eq!(overridden.model.as_deref(), Some("gpt-picked"));
        assert_eq!(overridden.thinking_effort.as_deref(), Some("low"));
        assert!(!overridden.fast_mode);
    }
}
