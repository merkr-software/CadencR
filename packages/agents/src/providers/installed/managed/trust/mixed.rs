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
mod tests {
    use super::super::test_support::{fixture, sign, signed_plugin_catalog};
    use super::*;
    use serde_json::json;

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
