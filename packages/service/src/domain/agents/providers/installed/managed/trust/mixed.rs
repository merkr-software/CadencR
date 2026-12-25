use super::super::mixed_catalog::SignedMixedCatalog;
use super::*;

impl ManagedTrustStore {
    pub(super) fn verify_mixed(
        &self,
        index: SignedMixedCatalog,
    ) -> Result<VerifiedManagedProviderIndex, ManagedTrustError> {
        let invalid = |message: String| {
            ManagedTrustError::new(ManagedTrustErrorCode::InvalidSignedPayload, message)
        };
        let original = serde_json::to_value(&index.signed).map_err(|e| invalid(e.to_string()))?;
        let canonical = cadencr_registry_core::canonical_json_bytes(&original);
        if canonical.len() > cadencr_registry_core::MAX_CATALOG_BYTES {
            return Err(invalid("mixed catalog exceeds size budget".into()));
        }
        // Authenticate the whole original mixed payload before interpreting entries.
        let signer_key_id = self.verify_bytes(&canonical, &index.signature)?;
        if index.signed.schema_version != 2 {
            return Err(invalid("mixed catalog schema must equal 2".into()));
        }
        cadencr_registry_core::validate_catalog_payload_at(&original, true, chrono::Utc::now())
            .map_err(|e| invalid(e.to_string()))?;
        let envelope = SignedProviderCatalog::Mixed(index);
        let signed = envelope.provider_view().map_err(invalid)?;
        for package in &signed.packages {
            package
                .validate_contract()
                .map_err(|e| invalid(e.to_string()))?;
        }
        Ok(VerifiedManagedProviderIndex {
            envelope,
            provider_view: signed,
            signer_key_id,
            signing_bytes: canonical,
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use chrono::{Duration, SecondsFormat, Utc};
    use ed25519_dalek::{Signer as _, SigningKey};
    use serde_json::{json, Value};

    fn sign(index: &mut SignedMixedCatalog) {
        let bytes = cadencr_registry_core::canonical_json_bytes(
            &serde_json::to_value(&index.signed).unwrap(),
        );
        index.signature.value = base64::engine::general_purpose::STANDARD
            .encode(SigningKey::from_bytes(&[51; 32]).sign(&bytes).to_bytes());
    }
    fn fixture(providers: bool) -> (ManagedTrustStore, SignedMixedCatalog) {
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
    #[test]
    fn signed_handoff_filters_only_discovery_and_keeps_original_receipt_authority() {
        let (trust, mut index) = fixture(true);
        index.signed.packages[0]["package"]["agent"]["repository"] =
            json!("https://github.com/acme/agent");
        sign(&mut index);
        let previous = index.clone();
        let old = index.signed.packages[0].clone();
        let id = old["package"]["agent"]["id"].as_str().unwrap();
        let version = old["package"]["agent"]["version"].as_str().unwrap();
        use sha2::{Digest as _, Sha256};
        let digest = Sha256::digest(cadencr_registry_core::canonical_json_bytes(&old))
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        index.signed.provider_handoffs = vec![serde_json::from_value(json!({"provider_id":id,
            "from":{"publisher":old["package"]["host"]["publisher"],"repository":old["package"]["agent"]["repository"]},
            "to":{"publisher":"edjubert","repository":"https://github.com/edjubert/pi"},
            "retired_versions":{version:digest},
            "authorization":"https://github.com/owner/registry/pull/22#issuecomment-1",
            "reason":"Retire the previous connector; saved session compatibility is unverified."})).unwrap()];
        assert!(trust.verify_index(index.clone()).is_err());
        sign(&mut index);
        let wire = serde_json::to_value(&index).unwrap();
        let verified = trust.verify_index(index).unwrap();
        assert!(verified.index().packages.is_empty());
        assert_eq!(serde_json::to_value(verified.envelope()).unwrap(), wire);
        assert!(verified
            .resolve_current_platform(id, version, "0.16.0")
            .is_err());
        // Historical installation receipts authenticate against their original catalog.
        assert_eq!(
            trust.verify_index(previous).unwrap().index().packages.len(),
            1
        );
    }

    #[test]
    fn verifies_entire_mixed_payload_then_resolves_provider_without_rewriting_proof() {
        let (trust, index) = fixture(true);
        let original = cadencr_registry_core::canonical_json_bytes(
            &serde_json::to_value(&index.signed).unwrap(),
        );
        let wire = serde_json::to_value(&index).unwrap();
        let verified = trust.verify_index(index).unwrap();
        assert_eq!(verified.signing_bytes(), original);
        assert_eq!(serde_json::to_value(verified.envelope()).unwrap(), wire);
        assert_eq!(verified.index().packages.len(), 1);
        assert_eq!(
            verified
                .resolve_current_platform("acme-agent", "1.2.3", "0.12.0")
                .unwrap()
                .provider_id,
            "acme-agent"
        );
    }
    /// A catalog whose provider `acme-agent` and theme `acme-agent-theme`
    /// (both 1.2.3) are members of one plugin, beside an entry of a kind this
    /// build does not know.
    pub(crate) fn signed_plugin_catalog() -> (ManagedTrustStore, SignedMixedCatalog) {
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
    #[test]
    fn plugin_members_resolve_like_standalone_entries_and_newer_kinds_are_skipped() {
        let (trust, index) = signed_plugin_catalog();
        let verified = trust.verify_index(index).unwrap();
        assert_eq!(verified.index().packages.len(), 1);
        assert_eq!(
            verified
                .resolve_current_platform("acme-agent", "1.2.3", "0.12.0")
                .unwrap()
                .provider_id,
            "acme-agent"
        );
    }
    #[test]
    fn themes_only_is_a_verified_empty_provider_view_not_a_fake_provider() {
        let (trust, index) = fixture(false);
        let verified = trust.verify_index(index).unwrap();
        assert!(verified.index().packages.is_empty());
        assert_eq!(
            verified
                .resolve_current_platform("midnight", "1.0.0", "0.12.0")
                .unwrap_err()
                .code,
            super::super::super::ManagedContractErrorCode::PackageNotFound
        );
    }
    #[test]
    fn keys_tampering_closed_theme_fields_and_schema_fallback_fail_closed() {
        let (trust, index) = fixture(true);
        let mut tampered = index.clone();
        tampered.signed.packages[1]["package"]["theme"]["name"] = json!("Changed");
        assert_eq!(
            trust.verify_index(tampered).unwrap_err().code,
            ManagedTrustErrorCode::InvalidSignature
        );
        let mut unknown = index.clone();
        unknown.signature.key_id = "untrusted".into();
        assert_eq!(
            trust.verify_index(unknown).unwrap_err().code,
            ManagedTrustErrorCode::UnknownSigningKey
        );
        assert_eq!(
            ManagedTrustStore::default()
                .verify_index(index.clone())
                .unwrap_err()
                .code,
            ManagedTrustErrorCode::TrustNotConfigured
        );
        let mut invalid = index.clone();
        invalid.signed.packages[1]["package"]["theme"]["distribution"]["cmd"] = json!("evil");
        sign(&mut invalid);
        assert_eq!(
            trust.verify_index(invalid).unwrap_err().code,
            ManagedTrustErrorCode::InvalidSignedPayload
        );
        let mut fallback = index;
        fallback.signed.schema_version = 1;
        sign(&mut fallback);
        let wire: SignedProviderCatalog =
            serde_json::from_value(serde_json::to_value(fallback).unwrap()).unwrap();
        assert_eq!(
            trust.verify_index(wire).unwrap_err().code,
            ManagedTrustErrorCode::InvalidSignedPayload
        );
    }
}
