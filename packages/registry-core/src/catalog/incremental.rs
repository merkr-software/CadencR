use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::package::identity;
use crate::signing::{parse_public_key, verify_envelope_at, PayloadCheck};
use crate::{PreparedSigningPayload, RegistryError};

/// Authenticate the previous publication snapshot, including expired snapshots.
/// Expiration permits renewal, never bypasses schema, identity or signature checks.
#[bon::builder]
pub fn verify_publication_baseline(
    previous_bytes: &[u8],
    public_key_bytes: &[u8],
    key_id: &str,
    trust: Option<&crate::VerifiedRegistryTrust>,
) -> Result<Vec<Value>, RegistryError> {
    let baseline = verified_baseline(previous_bytes, public_key_bytes, key_id, trust)?;
    Ok(baseline["signed"]["packages"]
        .as_array()
        .expect("verified packages")
        .clone())
}

/// Merge a bounded publication delta into an authenticated immutable history.
/// An empty delta renews validity without redistributing existing packages.
#[bon::builder]
pub fn prepare_incremental_publication_index(
    previous_bytes: Option<&[u8]>,
    public_key_bytes: &[u8],
    key_id: &str,
    trust: Option<&crate::VerifiedRegistryTrust>,
    packages: Vec<Value>,
    #[builder(default)] provider_handoffs: Vec<crate::ProviderHandoff>,
    #[builder(default = 1)] schema_version: u64,
    #[builder(default)] allow_schema_upgrade: bool,
    generated_at: &str,
    expires_at: &str,
) -> Result<PreparedSigningPayload, RegistryError> {
    let public_key = parse_public_key(public_key_bytes)?;
    if let Some(trust) = trust {
        if trust.active_key(key_id)? != &public_key {
            return Err(RegistryError::single(
                "current signer does not match trusted generation",
            ));
        }
    }
    let Some(bytes) = previous_bytes else {
        if !provider_handoffs.is_empty() {
            return Err(RegistryError::single(
                "provider handoff requires an authenticated baseline",
            ));
        }
        crate::validate_signing_key_id(key_id)?;
        return super::prepare_publication_index()
            .packages(packages)
            .schema_version(schema_version)
            .generated_at(generated_at)
            .expires_at(expires_at)
            .call();
    };
    let baseline = verified_baseline(bytes, public_key_bytes, key_id, trust)?;
    let previous_schema = baseline["signed"]["schema_version"]
        .as_u64()
        .expect("verified schema");
    if schema_version < previous_schema
        || (schema_version != previous_schema && !allow_schema_upgrade)
    {
        return Err(RegistryError::single(
            "catalog schema transition requires explicit upgrade and never permits downgrade",
        ));
    }
    let mut merged = baseline["signed"]["packages"]
        .as_array()
        .expect("verified packages")
        .clone();
    if previous_schema == 1 && schema_version == 2 {
        merged = merged
            .into_iter()
            .map(|package| serde_json::json!({"kind":"provider","package":package}))
            .collect();
    }
    // A baseline signed by a newer registry may carry kinds this build does
    // not know; republishing it would drop or misjudge them.
    let positions = merged
        .iter()
        .enumerate()
        .map(|(position, value)| {
            package_key(value).map(|key| (key, position)).map_err(|_| {
                RegistryError::single(
                    "baseline catalog contains a package kind this publisher cannot republish",
                )
            })
        })
        .collect::<Result<HashMap<_, _>, _>>()?;
    let mut delta = HashSet::new();
    for package in packages {
        let key = package_key(&package)?;
        if !delta.insert(key.clone()) {
            return Err(RegistryError::single(
                "duplicate id@version in publication delta",
            ));
        }
        if let Some(position) = positions.get(&key) {
            if merged[*position] != package {
                return Err(RegistryError::single(format!(
                    "catalog mutates previous package {}@{}",
                    key.0, key.1
                )));
            }
        } else {
            merged.push(package);
        }
    }
    let mut handoffs = crate::provider_handoff::records(&baseline["signed"])?;
    handoffs.extend(provider_handoffs);
    let prepared = super::prepare_publication_index()
        .provider_handoffs(handoffs)
        .packages(merged)
        .schema_version(schema_version)
        .generated_at(generated_at)
        .expires_at(expires_at)
        .call()?;
    let candidate = crate::parse_json_bytes(prepared.canonical_payload())
        .map_err(|_| RegistryError::single("prepared publication index is invalid"))?;
    crate::snapshot::continuity::validate_continuity(&baseline["signed"], &candidate)?;
    Ok(prepared)
}

/// A catalog entry's immutable key: `(id, version)`, or for listing media
/// `(media:<kind>:<id>, version)` of the entry it describes.
fn package_key(package: &Value) -> Result<(String, String), RegistryError> {
    if crate::is_media_entry(package) {
        return crate::media::media_key(package)
            .ok_or_else(|| RegistryError::single("listing media must name its target entry"));
    }
    identity(package)
        .map(|(id, version)| (id.to_owned(), version.to_owned()))
        .ok_or_else(|| RegistryError::single("publication package identity is invalid"))
}

fn verified_baseline(
    bytes: &[u8],
    key: &[u8],
    key_id: &str,
    trust: Option<&crate::VerifiedRegistryTrust>,
) -> Result<Value, RegistryError> {
    if bytes.len() > crate::MAX_CATALOG_BYTES || key.len() > 16 * 1024 {
        return Err(RegistryError::single(
            "publication baseline or key exceeds input limits",
        ));
    }
    crate::validate_signing_key_id(key_id)?;
    let key = parse_public_key(key)?;
    let baseline = crate::parse_json_bytes(bytes)
        .map_err(|_| RegistryError::single("previous index must be valid JSON"))?;
    match trust {
        Some(trust) => {
            trust.verify_catalog(
                &baseline,
                crate::CatalogTrustPurpose::Baseline,
                chrono::Utc::now(),
            )?;
        }
        None => {
            verify_envelope_at(
                &baseline,
                &key,
                key_id,
                PayloadCheck::history(chrono::Utc::now()),
            )?;
        }
    }
    super::validate_catalog_identities(crate::provider_handoff::active_packages(
        &baseline["signed"],
    )?)?;
    Ok(baseline)
}

#[cfg(test)]
mod tests {
    use base64::prelude::{Engine as _, BASE64_STANDARD};
    use chrono::{Duration, SecondsFormat, Utc};
    use ed25519_dalek::{Signer as _, SigningKey};
    use serde_json::json;

    use super::*;

    fn package(version: &str) -> Value {
        let mut value: Value = serde_json::from_str(include_str!(
            "../../../../tooling/marketplace-registry/tests/fixtures/example-provider.json.fixture"
        ))
        .unwrap();
        value["agent"]["version"] = json!(version);
        value
    }

    fn window(minutes: i64) -> (String, String) {
        let generated = Utc::now() - Duration::minutes(minutes);
        (
            generated.to_rfc3339_opts(SecondsFormat::Secs, true),
            (generated + Duration::days(1)).to_rfc3339_opts(SecondsFormat::Secs, true),
        )
    }

    fn baseline(packages: Vec<Value>) -> (Vec<u8>, Vec<u8>) {
        signed_baseline(packages, 1)
    }

    fn signed_baseline(packages: Vec<Value>, schema_version: u64) -> (Vec<u8>, Vec<u8>) {
        let key = SigningKey::from_bytes(&[7; 32]);
        let (generated, expires) = window(3);
        let prepared = super::super::prepare_publication_index()
            .packages(packages)
            .schema_version(schema_version)
            .generated_at(&generated)
            .expires_at(&expires)
            .call()
            .unwrap();
        let signature = key.sign(prepared.canonical_payload());
        let signed: Value = serde_json::from_slice(prepared.canonical_payload()).unwrap();
        let envelope = json!({"signed":signed,"signature":{
            "algorithm":"ed25519", "key_id":"test-key", "value":BASE64_STANDARD.encode(signature.to_bytes())
        }});
        let mut der = b"\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00".to_vec();
        der.extend_from_slice(key.verifying_key().as_bytes());
        let public =
            pem_rfc7468::encode_string("PUBLIC KEY", pem_rfc7468::LineEnding::LF, &der).unwrap();
        (serde_json::to_vec(&envelope).unwrap(), public.into_bytes())
    }

    fn prepare(
        bytes: &[u8],
        key: &[u8],
        packages: Vec<Value>,
    ) -> Result<PreparedSigningPayload, RegistryError> {
        let (generated, expires) = window(1);
        prepare_incremental_publication_index()
            .previous_bytes(bytes)
            .public_key_bytes(key)
            .key_id("test-key")
            .packages(packages)
            .generated_at(&generated)
            .expires_at(&expires)
            .call()
    }

    fn theme(version: &str) -> Value {
        let mut theme = crate::marketplace::tests::theme();
        theme["package"]["theme"]["version"] = json!(version);
        theme
    }

    fn media(theme: &Value, caption: &str) -> Value {
        let release = "https://github.com/acme/themes/releases/download/v1";
        crate::media_entry(
            theme,
            &json!({"gallery":[{"url":format!("{release}/shot.png"),
            "sha256":"a".repeat(64),"size":10,"media_type":"image/png","width":10,"height":10,
            "caption":caption}]}),
        )
        .unwrap()
    }

    fn prepare_v2(bytes: &[u8], key: &[u8], packages: Vec<Value>) -> Result<Value, RegistryError> {
        let (generated, expires) = window(1);
        let prepared = prepare_incremental_publication_index()
            .previous_bytes(bytes)
            .public_key_bytes(key)
            .key_id("test-key")
            .schema_version(2)
            .packages(packages)
            .generated_at(&generated)
            .expires_at(&expires)
            .call()?;
        Ok(serde_json::from_slice(prepared.canonical_payload()).unwrap())
    }

    #[test]
    fn media_republishes_grows_with_its_version_and_stays_immutable() {
        let (first, second) = (theme("1.0.0"), theme("2.0.0"));
        let signed = vec![first.clone(), media(&first, "One")];
        let (bytes, key) = signed_baseline(signed.clone(), 2);
        let renewed = prepare_v2(&bytes, &key, vec![]).unwrap();
        assert_eq!(renewed["packages"], json!(signed));
        // A new version brings its media; the delta's order does not matter.
        let grown = prepare_v2(
            &bytes,
            &key,
            vec![media(&second, "Two"), second.clone(), signed[1].clone()],
        )
        .unwrap();
        let expected = [signed.clone(), vec![second.clone(), media(&second, "Two")]].concat();
        assert_eq!(grown["packages"], json!(expected));
        let mutated = prepare_v2(&bytes, &key, vec![media(&first, "Changed")]);
        assert!(mutated.unwrap_err().to_string().contains("mutates"));
        let twice = prepare_v2(
            &bytes,
            &key,
            vec![second.clone(), media(&second, "Two"), media(&second, "Two")],
        );
        assert!(twice.unwrap_err().to_string().contains("duplicate"));
        let orphan = prepare_v2(&bytes, &key, vec![media(&second, "Two")]);
        assert!(orphan.unwrap_err().to_string().contains("no catalog entry"));
        // A published version never gains media later.
        let (bare, key) = signed_baseline(vec![first.clone()], 2);
        let late = prepare_v2(&bare, &key, vec![media(&first, "Late")]);
        assert!(late.unwrap_err().to_string().contains("adds listing media"));
        // Nor loses it.
        let baseline: Value = serde_json::from_slice(&bytes).unwrap();
        let mut removed = renewed.clone();
        removed["packages"] = json!([first]);
        let error = crate::snapshot::continuity::validate_continuity(&baseline["signed"], &removed);
        assert!(error
            .unwrap_err()
            .to_string()
            .contains("previous listing media"));
    }

    #[test]
    fn grows_past_one_hundred_versions_and_renews_without_delta() {
        let history = (1..=120)
            .map(|patch| {
                let mut value = package(&format!("1.0.{patch}"));
                value["agent"]["description"] = "x".repeat(10_000).into();
                value
            })
            .collect::<Vec<_>>();
        let (bytes, key) = baseline(history.clone());
        assert!(bytes.len() > 1024 * 1024);
        let prepared = prepare(&bytes, &key, vec![package("2.0.0")]).unwrap();
        let value: Value = serde_json::from_slice(prepared.canonical_payload()).unwrap();
        assert_eq!(value["packages"].as_array().unwrap().len(), 121);
        assert_eq!(value["packages"][0], history[0]);
        let renewed = prepare(&bytes, &key, vec![]).unwrap();
        let value: Value = serde_json::from_slice(renewed.canonical_payload()).unwrap();
        assert_eq!(value["packages"], json!(history));
    }

    #[test]
    fn a_baseline_with_a_newer_kind_is_refused_not_a_panic() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let (_, public) = baseline(vec![package("1.0.0")]);
        let (generated, expires) = window(3);
        let payload = json!({"schema_version":2,"generated_at":generated,"expires_at":expires,
            "packages":[{"kind":"provider","package":package("1.0.0")},
                {"kind":"skill","package":{"skill":{"id":"review","version":"1.0.0"}}}]});
        let signature = key.sign(&crate::canonical_json_bytes(&payload));
        let envelope = json!({"signed":payload,"signature":{
            "algorithm":"ed25519", "key_id":"test-key", "value":BASE64_STANDARD.encode(signature.to_bytes())
        }});
        let (generated, expires) = window(1);
        let error = prepare_incremental_publication_index()
            .previous_bytes(&serde_json::to_vec(&envelope).unwrap())
            .public_key_bytes(&public)
            .key_id("test-key")
            .packages(vec![])
            .schema_version(2)
            .generated_at(&generated)
            .expires_at(&expires)
            .call()
            .unwrap_err();
        assert!(error.to_string().contains("cannot republish"), "{error}");
    }

    #[test]
    fn rejects_tampering_mutation_duplicate_delta_and_owner_changes() {
        let original = package("1.0.0");
        let (bytes, key) = baseline(vec![original.clone()]);
        assert!(prepare(&bytes, &key, vec![original.clone()]).is_ok());
        let mut changed = original.clone();
        changed["agent"]["name"] = json!("changed");
        assert!(prepare(&bytes, &key, vec![changed])
            .unwrap_err()
            .to_string()
            .contains("mutates"));
        assert!(prepare(&bytes, &key, vec![original.clone(), original]).is_err());
        let mut owned = package("2.0.0");
        owned["host"]["publisher"] = json!("other");
        assert!(prepare(&bytes, &key, vec![owned]).is_err());
        let mut tampered: Value = serde_json::from_slice(&bytes).unwrap();
        tampered["signed"]["packages"][0]["agent"]["name"] = json!("tampered");
        assert!(prepare(&serde_json::to_vec(&tampered).unwrap(), &key, vec![]).is_err());
        assert!(verify_publication_baseline()
            .previous_bytes(&bytes)
            .public_key_bytes(&key)
            .key_id("different-key")
            .call()
            .is_err());
    }
    #[test]
    fn explicit_authenticated_schema_upgrade_preserves_legacy_body_and_kind() {
        let mut legacy = package("1.0.0");
        legacy["agent"]["protocol_extension"] = json!({"version": 1});
        let (bytes, key) = baseline(vec![legacy.clone()]);
        let (generated, expires) = window(1);
        let run = |allow| {
            prepare_incremental_publication_index()
                .previous_bytes(&bytes)
                .public_key_bytes(&key)
                .key_id("test-key")
                .schema_version(2)
                .allow_schema_upgrade(allow)
                .packages(Vec::new())
                .generated_at(&generated)
                .expires_at(&expires)
                .call()
        };
        assert!(run(false).is_err());
        let candidate: Value =
            serde_json::from_slice(run(true).unwrap().canonical_payload()).unwrap();
        assert_eq!(candidate["schema_version"], 2);
        assert_eq!(candidate["packages"][0]["kind"], "provider");
        assert_eq!(candidate["packages"][0]["package"], legacy);
        let mut swapped = candidate.clone();
        swapped["packages"][0]["kind"] = json!("theme");
        let baseline: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(
            crate::snapshot::continuity::validate_continuity(&baseline["signed"], &swapped)
                .is_err()
        );
        let mut downgrade = baseline["signed"].clone();
        downgrade["generated_at"] = json!("2099-01-01T00:00:00Z");
        assert!(crate::snapshot::continuity::validate_continuity(&candidate, &downgrade).is_err());
    }
}
