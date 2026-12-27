//! A signed catalog for the tests of every kind installed from the marketplace.

use base64::Engine as _;
use cadencr_agents::providers::installed::managed::trust::{ManagedTrustStore, TrustedIndexKey};
use chrono::Utc;
use ed25519_dalek::{Signer as _, SigningKey};

use super::SignedMixedCatalog;

/// A catalog of one theme, valid for an hour, and the trust that signed it
/// (key `test`, seed 19).
pub fn signed() -> (SignedMixedCatalog, ManagedTrustStore) {
    let now = Utc::now();
    let payload = serde_json::json!({"schema_version":2,"generated_at":(now-chrono::Duration::minutes(1)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),"expires_at":(now+chrono::Duration::hours(1)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),"packages":[{"kind":"theme","package":{"theme":{"id":"midnight","name":"Midnight","description":"Dark theme","version":"1.0.0","repository":"https://github.com/acme/themes","license":"MIT","document_version":1,"distribution":{"archive":"https://github.com/acme/themes/releases/download/v1/theme.tar.gz","sha256":"a".repeat(64)}},"host":{"publisher":"acme","compatibility":{"min_app_version":"0.1.0"}}}}]});
    let key = SigningKey::from_bytes(&[19; 32]);
    let bytes = cadencr_registry_core::validate_catalog_payload_at(&payload, false, now).unwrap();
    let envelope = serde_json::json!({"signed":payload,"signature":{"algorithm":"ed25519","key_id":"test","value":base64::engine::general_purpose::STANDARD.encode(key.sign(&bytes).to_bytes())}});
    (
        serde_json::from_value(envelope).unwrap(),
        ManagedTrustStore::new([
            TrustedIndexKey::new("test", key.verifying_key().to_bytes()).unwrap()
        ]),
    )
}
