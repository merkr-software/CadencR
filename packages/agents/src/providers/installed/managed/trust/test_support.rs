//! Signed catalogs for the tests of this domain and of the marketplace above it.

use base64::Engine as _;
use chrono::{Duration, SecondsFormat, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{json, Value};

use super::super::mixed_catalog::SignedMixedCatalog;
use super::{ManagedTrustStore, TrustedIndexKey};

pub(super) fn sign(index: &mut SignedMixedCatalog) {
    let bytes =
        cadencr_registry_core::canonical_json_bytes(&serde_json::to_value(&index.signed).unwrap());
    index.signature.value = base64::engine::general_purpose::STANDARD
        .encode(SigningKey::from_bytes(&[51; 32]).sign(&bytes).to_bytes());
}

pub(super) fn fixture(providers: bool) -> (ManagedTrustStore, SignedMixedCatalog) {
    let legacy: Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../service/tests/fixtures/managed_provider_index/v1/valid.json"
    )))
    .unwrap();
    let provider = legacy["signed"]["packages"][0].clone();
    let theme = json!({"kind":"theme","package":{"theme":{"id":"midnight","name":"Midnight","description":"Dark theme","version":"1.0.0","repository":"https://github.com/acme/themes","license":"MIT","document_version":1,"distribution":{"archive":"https://github.com/acme/themes/releases/download/v1/theme.tar.gz","sha256":"a".repeat(64)}},"host":{"publisher":"acme","compatibility":{"min_app_version":"0.12.0"}}}});
    let now = Utc::now() - Duration::minutes(1);
    let mut packages = Vec::new();
    if providers {
        packages.push(json!({"kind":"provider","package":provider}));
    }
    packages.push(theme);
    let value = json!({"signed":{"schema_version":2,"generated_at":now.to_rfc3339_opts(SecondsFormat::Secs,true),"expires_at":(now+Duration::days(1)).to_rfc3339_opts(SecondsFormat::Secs,true),"packages":packages},"signature":{"algorithm":"ed25519","key_id":"mixed-test","value":""}});
    let mut index: SignedMixedCatalog = serde_json::from_value(value).unwrap();
    sign(&mut index);
    let trust = ManagedTrustStore::new([TrustedIndexKey::new(
        "mixed-test",
        SigningKey::from_bytes(&[51; 32]).verifying_key().to_bytes(),
    )
    .unwrap()]);
    (trust, index)
}

/// A catalog whose provider `acme-agent` and theme `acme-agent-theme`
/// (both 1.2.3) are members of one plugin, beside an entry of a kind this
/// build does not know.
pub fn signed_plugin_catalog() -> (ManagedTrustStore, SignedMixedCatalog) {
    let (trust, mut index) = fixture(true);
    let mut provider = index.signed.packages.remove(0);
    let mut theme = index.signed.packages.remove(0);
    let repository = json!("https://github.com/acme/agent");
    let compatibility = json!({"min_app_version":"0.11.0"});
    provider["package"]["agent"]["repository"] = repository.clone();
    provider["package"]["host"]["compatibility"] = compatibility.clone();
    let descriptor = &mut theme["package"]["theme"];
    descriptor["id"] = json!("acme-agent-theme");
    descriptor["version"] = json!("1.2.3");
    descriptor["repository"] = repository.clone();
    descriptor["distribution"]["archive"] =
        json!("https://github.com/acme/agent/releases/download/v1.2.3/theme.tar.gz");
    theme["package"]["host"]["compatibility"] = compatibility.clone();
    index.signed.packages = vec![
        json!({"kind":"plugin","package":{
            "plugin":{"id":"acme","name":"Acme","description":"Agent and theme",
                "version":"1.2.3","repository":repository,"license":"MIT"},
            "host":{"publisher":"acme","compatibility":compatibility},
            "contributes":[provider, theme]}}),
        json!({"kind":"skill","package":{"skill":{"id":"review"}}}),
    ];
    sign(&mut index);
    (trust, index)
}
