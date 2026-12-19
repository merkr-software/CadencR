//! Machine pairing codes: one pasted string carrying everything the joining
//! machine needs to reach the code's machine and trust it.
//!
//! `cadencr-machine:` + base64url(JSON {v, node_id, name, urls, fingerprint,
//! secret, key?}). The fingerprint and the machine key travel with the code,
//! so the joining machine pins the certificate and binds the key without a
//! separate trust step: the code is the trust channel (copied by the user
//! from one screen to the other), like the QR. A code from a CadencR that
//! predates machine keys has no `key`.

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

const PREFIX: &str = "cadencr-machine:";
const VERSION: u8 = 1;
/// Longest code accepted, far above a real one (a few URLs).
const MAX_CODE_CHARS: usize = 4096;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MachineCode {
    pub v: u8,
    pub node_id: String,
    pub name: String,
    pub urls: Vec<String>,
    pub fingerprint: String,
    pub secret: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

impl MachineCode {
    pub fn encode(&self) -> String {
        let json = serde_json::to_vec(self).expect("a machine code always serializes");
        format!(
            "{PREFIX}{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json)
        )
    }

    /// Parse a pasted code; surrounding whitespace (a copied line) is fine.
    pub fn decode(code: &str) -> Result<Self, AppError> {
        let code = code.trim();
        let invalid = || {
            AppError::coded(
                axum::http::StatusCode::BAD_REQUEST,
                "MESH_PAIRING_CODE_MALFORMED",
                "This is not a CadencR machine pairing code",
            )
        };
        if code.len() > MAX_CODE_CHARS {
            return Err(invalid());
        }
        let body = code.strip_prefix(PREFIX).ok_or_else(invalid)?;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(body)
            .map_err(|_| invalid())?;
        let parsed: Self = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if parsed.v != VERSION {
            return Err(AppError::coded(
                axum::http::StatusCode::BAD_REQUEST,
                "MESH_PAIRING_CODE_VERSION",
                "This pairing code comes from another CadencR version; update both machines",
            )
            .with_public_details(json!({ "version": parsed.v })));
        }
        if parsed.urls.is_empty()
            || parsed.secret.is_empty()
            || !is_canonical_uuid(&parsed.node_id)
            || parsed.urls.iter().any(|url| !url.starts_with("https://"))
        {
            return Err(invalid());
        }
        Ok(parsed)
    }

    /// The code for `advert` (this machine) with the one-time `secret`.
    pub fn new(advert: &super::wire::NodeAdvert, secret: String) -> Self {
        Self {
            v: VERSION,
            node_id: advert.id.clone(),
            name: advert.name.clone(),
            urls: advert.urls.clone(),
            fingerprint: advert.fingerprint.clone().unwrap_or_default(),
            secret,
            key: advert.key.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> MachineCode {
        MachineCode {
            v: VERSION,
            node_id: "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f".into(),
            name: "Studio".into(),
            urls: vec![
                "https://192.168.1.20:5006".into(),
                "https://studio.ts.net".into(),
            ],
            fingerprint: "AB:CD".into(),
            secret: "secret".into(),
            key: Some("k".into()),
        }
    }

    /// A code minted by a CadencR that predates machine keys still decodes,
    /// with no key.
    #[test]
    fn a_code_without_a_key_still_decodes() {
        let mut json = serde_json::to_value(sample()).unwrap();
        json.as_object_mut().unwrap().remove("key");
        let old = format!(
            "{PREFIX}{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json.to_string())
        );
        assert_eq!(MachineCode::decode(&old).unwrap().key, None);
    }

    #[test]
    fn a_code_round_trips_and_tolerates_whitespace() {
        let code = sample().encode();
        assert!(code.starts_with(PREFIX));
        assert_eq!(
            MachineCode::decode(&format!("  {code}\n")).unwrap(),
            sample()
        );
    }

    #[test]
    fn malformed_codes_are_refused_with_a_code() {
        let code = |value: &MachineCode| value.encode();
        let mut no_url = sample();
        no_url.urls.clear();
        let mut plain_http = sample();
        plain_http.urls = vec!["http://192.168.1.20:5006".into()];
        let mut bad_id = sample();
        bad_id.node_id = "x".into();
        for bad in [
            "".to_string(),
            "cadencr-machine:!!!".to_string(),
            "https://192.168.1.20:5006/#code=abc".to_string(),
            code(&no_url),
            code(&plain_http),
            code(&bad_id),
            format!("{PREFIX}{}", "A".repeat(MAX_CODE_CHARS)),
        ] {
            let error = MachineCode::decode(&bad).unwrap_err();
            assert_eq!(error.code(), "MESH_PAIRING_CODE_MALFORMED", "{bad}");
        }
        let mut future = sample();
        future.v = 2;
        assert_eq!(
            MachineCode::decode(&future.encode()).unwrap_err().code(),
            "MESH_PAIRING_CODE_VERSION"
        );
    }
}
