use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::PathBuf;

use super::{
    effective_home, read_config_and_revision, CodexProfile, NullableString, ProfileDraft,
    ProfileUpdate, ValidationIssue, ValidationResult,
};
use crate::error::AppError;

pub fn validate_draft(draft: ProfileDraft) -> ValidationResult {
    let profile = profile_from_draft("validation".to_string(), draft);
    match validate_profile(&profile).and_then(|()| {
        let home = effective_home(&profile);
        let (_, revision) = read_config_and_revision(&profile)?;
        Ok((home, revision, profile.config_path.is_some()))
    }) {
        Ok((home, revision, config_exists)) => ValidationResult {
            valid: true,
            validation_scope: "local_syntax".to_string(),
            codex_compatible: None,
            errors: Vec::new(),
            effective_home: home.map(|path| path.to_string_lossy().into_owned()),
            config_exists,
            revision: Some(revision),
        },
        Err(error) => ValidationResult {
            valid: false,
            validation_scope: "local_syntax".to_string(),
            codex_compatible: None,
            errors: vec![ValidationIssue {
                field: "profile".to_string(),
                code: "INVALID_CODEX_PROFILE".to_string(),
                message: error.to_string(),
            }],
            effective_home: None,
            config_exists: false,
            revision: None,
        },
    }
}

pub(super) fn profile_from_draft(id: String, draft: ProfileDraft) -> CodexProfile {
    CodexProfile {
        id,
        name: draft.name.trim().to_string(),
        config_path: draft.config_path.map(PathBuf::from),
        env: draft.env,
        env_unset: normalize_unset(draft.env_unset),
    }
}

pub(super) fn apply_update(
    mut profile: CodexProfile,
    update: ProfileUpdate,
    allow_home_change: bool,
) -> Result<CodexProfile, AppError> {
    if let Some(name) = update.name {
        profile.name = name.trim().to_string();
    }
    if !matches!(update.config_path, NullableString::Missing) {
        let next = match update.config_path {
            NullableString::Value(path) => Some(PathBuf::from(path)),
            NullableString::Null => None,
            NullableString::Missing => unreachable!(),
        };
        if next != profile.config_path && !allow_home_change {
            return Err(AppError::Conflict(
                "a Codex profile's config home is immutable; create a new profile".to_string(),
            ));
        }
        profile.config_path = next;
    }
    if let Some(mut env) = update.env {
        for key in update.preserve_env_keys {
            let value = profile.env.get(&key).ok_or_else(|| {
                AppError::BadRequest(format!("cannot preserve unknown env key '{key}'"))
            })?;
            env.entry(key).or_insert_with(|| value.clone());
        }
        profile.env = env;
    } else if !update.preserve_env_keys.is_empty() {
        return Err(AppError::BadRequest(
            "preserve_env_keys requires an env replacement".to_string(),
        ));
    }
    if let Some(env_unset) = update.env_unset {
        profile.env_unset = normalize_unset(env_unset);
    }
    Ok(profile)
}

pub(super) fn validate_profile(profile: &CodexProfile) -> Result<(), AppError> {
    if profile.name.is_empty() {
        return Err(AppError::BadRequest(
            "profile name must not be empty".to_string(),
        ));
    }
    if let Some(path) = profile.config_path.as_deref() {
        if !path.is_absolute()
            || path.file_name().and_then(|name| name.to_str()) != Some("config.toml")
        {
            return Err(AppError::BadRequest(
                "config_path must be absolute and end with literal config.toml".to_string(),
            ));
        }
    }
    validate_env(&profile.env, &profile.env_unset)
}

fn validate_env(env: &HashMap<String, String>, unset: &[String]) -> Result<(), AppError> {
    let denied = [
        "LD_PRELOAD",
        "LD_LIBRARY_PATH",
        "DYLD_INSERT_LIBRARIES",
        "DYLD_LIBRARY_PATH",
        "DYLD_FRAMEWORK_PATH",
        "GIT_SSH_COMMAND",
        "GIT_EXEC_PATH",
        "GIT_EXTERNAL_DIFF",
        "PATH",
        "HOME",
        "SHELL",
        "NODE_OPTIONS",
        "PYTHONPATH",
        "SSL_CERT_FILE",
        "HOSTALIASES",
        "CODEX_HOME",
    ];
    let unset = unset.iter().collect::<HashSet<_>>();
    for key in env.keys().chain(unset.iter().copied()) {
        if key.is_empty() || key.contains('=') || key.bytes().any(|byte| byte == 0) {
            return Err(AppError::BadRequest(format!("invalid env key '{key}'")));
        }
        if denied.iter().any(|denied| key.eq_ignore_ascii_case(denied)) {
            return Err(AppError::BadRequest(format!(
                "env key '{key}' is not allowed"
            )));
        }
    }
    if env.keys().any(|key| unset.contains(key)) {
        return Err(AppError::BadRequest(
            "an env key cannot be both set and unset".to_string(),
        ));
    }
    if env.values().any(|value| value.contains('\0')) {
        return Err(AppError::BadRequest(
            "env values must not contain NUL bytes".to_string(),
        ));
    }
    Ok(())
}

fn normalize_unset(values: Vec<String>) -> Vec<String> {
    values
        .into_iter()
        .map(|value| value.trim().to_string())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_or_renamed_config() {
        for path in ["config.toml", "/tmp/codex.toml"] {
            let result = validate_profile(&CodexProfile {
                id: "id".into(),
                name: "name".into(),
                config_path: Some(path.into()),
                env: HashMap::new(),
                env_unset: Vec::new(),
            });
            assert!(matches!(result, Err(AppError::BadRequest(_))));
        }
    }

    #[test]
    fn explicit_secret_preservation_does_not_treat_stars_as_magic() {
        let existing = CodexProfile {
            id: "id".into(),
            name: "name".into(),
            config_path: None,
            env: HashMap::from([("TOKEN".into(), "secret".into())]),
            env_unset: Vec::new(),
        };
        let updated = apply_update(
            existing,
            ProfileUpdate {
                name: None,
                config_path: NullableString::Missing,
                env: Some(HashMap::from([("LABEL".into(), "***".into())])),
                env_unset: None,
                preserve_env_keys: vec!["TOKEN".into()],
            },
            true,
        )
        .unwrap();
        assert_eq!(updated.env["TOKEN"], "secret");
        assert_eq!(updated.env["LABEL"], "***");
    }

    #[test]
    fn update_distinguishes_missing_config_path_from_explicit_null() {
        let missing: ProfileUpdate = serde_json::from_value(serde_json::json!({})).unwrap();
        let null: ProfileUpdate =
            serde_json::from_value(serde_json::json!({ "config_path": null })).unwrap();
        assert!(matches!(missing.config_path, NullableString::Missing));
        assert!(matches!(null.config_path, NullableString::Null));
    }

    #[test]
    fn explicit_null_home_change_is_rejected_when_profile_is_referenced() {
        let existing = CodexProfile {
            id: "id".into(),
            name: "name".into(),
            config_path: Some(PathBuf::from("/tmp/home/config.toml")),
            env: HashMap::new(),
            env_unset: Vec::new(),
        };
        let result = apply_update(
            existing,
            ProfileUpdate {
                name: None,
                config_path: NullableString::Null,
                env: None,
                env_unset: None,
                preserve_env_keys: Vec::new(),
            },
            false,
        );
        assert!(matches!(result, Err(AppError::Conflict(_))));
    }

    #[test]
    fn env_replacement_removes_unpreserved_secret() {
        let existing = CodexProfile {
            id: "id".into(),
            name: "name".into(),
            config_path: None,
            env: HashMap::from([("TOKEN".into(), "secret".into())]),
            env_unset: Vec::new(),
        };
        let updated = apply_update(
            existing,
            ProfileUpdate {
                name: None,
                config_path: NullableString::Missing,
                env: Some(HashMap::new()),
                env_unset: None,
                preserve_env_keys: Vec::new(),
            },
            true,
        )
        .unwrap();
        assert!(updated.env.is_empty());
    }
}
