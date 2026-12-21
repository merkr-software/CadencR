//! The fingerprint of a profile's effective Codex configuration: a running
//! session respawns, resumed, when the fingerprint its next prompt resolves
//! differs from the one it was started with.

use serde_json::Value;

use cadencr_agent_api::adapter::RuntimeError;
use sha2::{Digest, Sha256};

/// Hash `config` (a `config/read` response, sorted in place) under the
/// profile's `stored_revision`.
pub(super) fn fingerprint_effective_config(
    stored_revision: &str,
    config: &mut Value,
) -> Result<String, RuntimeError> {
    // Codex serializes config maps from a HashMap, so key order differs on
    // every app-server; hash key-sorted or every prompt looks like a config
    // change and forces a respawn.
    config.sort_all_objects();
    let mut hashed = config.clone();
    without_project_trust(&mut hashed);
    let serialized = serde_json::to_vec(&hashed).map_err(|_| {
        RuntimeError::new("Codex effective configuration could not be fingerprinted")
    })?;
    let digest = Sha256::new()
        .chain_update(stored_revision)
        .chain_update(serialized)
        .finalize();
    Ok(hex::encode(digest))
}

/// Codex marks each project it opens a thread in as trusted, in the user's
/// `config.toml`: the first thread in a new project rewrites the file behind
/// every session's fingerprint, and their next prompts all respawned. Cadencr
/// passes the approval policy and sandbox itself, and a project layer that
/// trust enables shows in the configuration, so trust levels are left out,
/// with the layer file versions, which move with any edit of their file.
fn without_project_trust(read: &mut Value) {
    drop_trust_levels(read.get_mut("config"));
    for layer in read
        .get_mut("layers")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if let Some(layer) = layer.as_object_mut() {
            layer.remove("version");
            drop_trust_levels(layer.get_mut("config"));
        }
    }
    if let Some(origins) = read.get_mut("origins").and_then(Value::as_object_mut) {
        origins.retain(|key, _| !(key.starts_with("projects.") && key.ends_with(".trust_level")));
        for origin in origins.values_mut().filter_map(Value::as_object_mut) {
            origin.remove("version");
        }
    }
}

/// Remove `trust_level` from each `projects` entry of `config`, and the entries
/// it leaves empty.
fn drop_trust_levels(config: Option<&mut Value>) {
    let Some(projects) = config
        .and_then(|config| config.get_mut("projects"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for project in projects.values_mut().filter_map(Value::as_object_mut) {
        project.remove("trust_level");
    }
    projects.retain(|_, project| project.as_object().is_none_or(|fields| !fields.is_empty()));
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::fingerprint_effective_config;

    #[test]
    fn preserves_the_service_revision_format() {
        assert_eq!(
            fingerprint_effective_config("default", &mut json!({})).unwrap(),
            "c58e44f29def31af0cec7bfd3dfedb68c21ac7ed7963720f82fb3684f5a9bef5"
        );
    }

    #[test]
    fn effective_revision_ignores_object_key_order() {
        let mut ordered: serde_json::Value =
            serde_json::from_str(r#"{"config":{"a":1,"b":{"x":1,"y":2}}}"#).unwrap();
        let mut shuffled: serde_json::Value =
            serde_json::from_str(r#"{"config":{"b":{"y":2,"x":1},"a":1}}"#).unwrap();
        assert_eq!(
            fingerprint_effective_config("stored", &mut ordered).unwrap(),
            fingerprint_effective_config("stored", &mut shuffled).unwrap()
        );
    }

    #[test]
    fn effective_revision_tracks_config_layers_and_profile_changes() {
        let mut config = json!({"config": {"model": "native", "model_reasoning_effort": "low"}});
        let before = fingerprint_effective_config("stored", &mut config).unwrap();
        assert_eq!(
            before,
            fingerprint_effective_config("stored", &mut config).unwrap()
        );
        assert_ne!(
            before,
            fingerprint_effective_config("changed-env", &mut config).unwrap()
        );
        let mut layered = json!({"config": {"model": "project", "model_reasoning_effort": "high"}});
        assert_ne!(
            before,
            fingerprint_effective_config("stored", &mut layered).unwrap()
        );
    }

    fn read(trusted: &[&str], version: &str, model: &str) -> serde_json::Value {
        let projects: serde_json::Map<_, _> = trusted
            .iter()
            .map(|path| (path.to_string(), json!({"trust_level": "trusted"})))
            .collect();
        let origins: serde_json::Map<_, _> = trusted
            .iter()
            .map(|path| {
                (
                    format!("projects.{path}.trust_level"),
                    json!({"version": version}),
                )
            })
            .chain([("model".to_string(), json!({"version": version}))])
            .collect();
        let user = json!({"model": model, "projects": projects});
        json!({
            "config": user,
            "layers": [{"name": {"type": "user", "file": "/home/config.toml"}, "version": version, "config": user}],
            "origins": origins,
        })
    }

    fn revision(mut read: serde_json::Value) -> String {
        fingerprint_effective_config("stored", &mut read).unwrap()
    }

    /// Codex trusting the project of a new thread must not respawn every
    /// session at its next prompt.
    #[test]
    fn a_project_trusted_since_keeps_the_revision() {
        assert_eq!(
            revision(read(&["/a"], "sha256:1", "gpt")),
            revision(read(&["/a", "/b"], "sha256:2", "gpt"))
        );
    }

    #[test]
    fn a_layer_file_rewritten_alike_keeps_the_revision_and_an_edit_changes_it() {
        let before = revision(read(&["/a"], "sha256:1", "gpt"));
        assert_eq!(before, revision(read(&["/a"], "sha256:2", "gpt")));
        assert_ne!(before, revision(read(&["/a"], "sha256:1", "gpt-2")));
    }

    /// A project's own `.codex/config.toml` loads once the project is trusted:
    /// the layer it adds still changes the revision.
    #[test]
    fn a_project_layer_that_trust_enables_changes_the_revision() {
        let before = revision(read(&["/a"], "sha256:1", "gpt"));
        let mut trusted = read(&["/a", "/p"], "sha256:2", "gpt");
        trusted["layers"].as_array_mut().unwrap().push(json!({
            "name": {"type": "project", "dotCodexFolder": "/p/.codex"},
            "version": "sha256:9",
            "config": {"model": "gpt-project"},
        }));
        trusted["config"]["model"] = json!("gpt-project");
        assert_ne!(before, revision(trusted));
    }
}
