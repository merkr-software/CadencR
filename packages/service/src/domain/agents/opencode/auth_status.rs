//! OpenCode keeps provider credentials in `<data>/opencode/auth.json`. Any
//! entry there means it can reach a model. An empty or missing file does not
//! mean the opposite: keys can come from the environment or the project's
//! config, and some models need none, so that answer is unknown.

use std::collections::HashMap;
use std::path::Path;

use async_trait::async_trait;

use crate::domain::agents::auth_probe::{AuthProbeResult, ProviderAuthProbe};

#[derive(Debug)]
pub(crate) struct OpenCodeAuthProbe;

#[async_trait]
impl ProviderAuthProbe for OpenCodeAuthProbe {
    async fn probe(
        &self,
        _binary: &Path,
        _env: Option<&HashMap<String, String>>,
    ) -> AuthProbeResult {
        let Some(path) =
            crate::domain::imports::opencode_data_dir().map(|dir| dir.join("auth.json"))
        else {
            return AuthProbeResult::unknown("cannot locate OpenCode's data directory");
        };
        match tokio::fs::read(&path).await {
            Ok(contents) => from_credentials(&contents, &path),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => no_stored_credentials(),
            Err(error) => {
                AuthProbeResult::unknown(format!("cannot read {}: {error}", path.display()))
            }
        }
    }
}

fn from_credentials(contents: &[u8], path: &Path) -> AuthProbeResult {
    match serde_json::from_slice::<serde_json::Value>(contents) {
        Ok(serde_json::Value::Object(entries)) if !entries.is_empty() => {
            AuthProbeResult::known(true)
        }
        Ok(serde_json::Value::Object(_)) => no_stored_credentials(),
        Ok(_) => AuthProbeResult::unknown(format!("{} is not a JSON object", path.display())),
        Err(error) => AuthProbeResult::unknown(format!("cannot parse {}: {error}", path.display())),
    }
}

fn no_stored_credentials() -> AuthProbeResult {
    AuthProbeResult::unknown(
        "OpenCode stores no credentials; it may still use keys from the environment",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_credential_means_connected() {
        let path = Path::new("/x/auth.json");
        let stored = br#"{"anthropic":{"type":"oauth"}}"#;
        assert_eq!(from_credentials(stored, path), AuthProbeResult::known(true));
    }

    #[test]
    fn none_stored_or_unreadable_is_unknown() {
        let path = Path::new("/x/auth.json");
        for contents in [&b"{}"[..], b"[]", b"not json"] {
            assert_eq!(from_credentials(contents, path).authenticated, None);
        }
    }
}
