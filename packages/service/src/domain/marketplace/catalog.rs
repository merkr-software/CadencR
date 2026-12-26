//! The signed mixed catalog: verification, the monotonic high-water cache
//! and entry resolution for any extension kind.
use super::invalid;
use super::kind::entry_invalid;
use super::storage;
use crate::domain::agents::providers::installed::managed::mixed_catalog::SignedMixedCatalog;
use crate::domain::agents::providers::installed::managed::trust::{
    ManagedTrustErrorCode, ManagedTrustStore,
};
use crate::domain::agents::providers::installed::managed::verified_memo::VerifiedMemo;
use crate::error::AppError;
use crate::shared::file_stamp::Stamp;
use chrono::Utc;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

mod acquisition;
pub use acquisition::{acquire_catalog, acquire_with_policy, cached_catalog, verified_catalog};

/// Every catalog signature check goes through here; its debug event is how a
/// running service shows how often it pays for one.
fn signature_check(purpose: &'static str) {
    tracing::debug!(
        target: "cadencr::marketplace",
        purpose,
        root = %storage::root().display(),
        "catalog signature check"
    );
    #[cfg(test)]
    tests::count_signature_check();
}
pub fn verify(
    index: &SignedMixedCatalog,
    trust: &ManagedTrustStore,
    allow_expired: bool,
) -> Result<(), AppError> {
    signature_check("verify");
    if index.signed.schema_version != 2 {
        return Err(invalid("catalog must use mixed schema 2"));
    }
    let payload = serde_json::to_value(&index.signed).map_err(invalid)?;
    let bytes =
        cadencr_registry_core::validate_catalog_payload_at(&payload, allow_expired, Utc::now())
            .map_err(invalid)?;
    if allow_expired {
        return trust
            .authenticate_catalog_history(&serde_json::to_value(index).map_err(invalid)?)
            .map_err(|error| invalid(error.to_string()));
    }
    trust
        .verify_bytes(&bytes, &index.signature)
        .map_err(|error| {
            // An unusable trust says so; anything else is this signature.
            let code = match error.code {
                ManagedTrustErrorCode::ConfigurationInvalid => error.code.as_str(),
                _ => "REGISTRY_SIGNATURE_INVALID",
            };
            AppError::coded(axum::http::StatusCode::BAD_REQUEST, code, error.to_string())
        })?;
    Ok(())
}
pub fn resolve_kind(
    index: &SignedMixedCatalog,
    id: &str,
    version: &str,
    kind: &str,
) -> Result<Value, AppError> {
    let entry = find_entry(index, id, version, kind)?;
    ensure_compatible(&entry["package"], kind)?;
    Ok(entry["package"].clone())
}
/// The signed entry `kind`'s installer handles: a page (`kind: "page"`) is a
/// tab package, so it is found as `tab`. Plugin members resolve like
/// standalone entries of their kind.
pub fn find_entry<'a>(
    index: &'a SignedMixedCatalog,
    id: &str,
    version: &str,
    kind: &str,
) -> Result<&'a Value, AppError> {
    cadencr_registry_core::catalog_members(&index.signed.packages)
        .find(|entry| package_version(entry, kind) == Some((id, version)))
        .ok_or_else(|| entry_invalid(kind, "version is absent from signed catalog"))
}
/// The id of the plugin of several parts that publishes this package; `None`
/// when it is published on its own.
pub fn owning_plugin(
    index: &SignedMixedCatalog,
    id: &str,
    version: &str,
    kind: &str,
) -> Option<String> {
    let owner = index.signed.packages.iter().find(|entry| {
        cadencr_registry_core::plugin_members(entry)
            .iter()
            .any(|member| package_version(member, kind) == Some((id, version)))
    })?;
    let (plugin, _) = package_version(owner, cadencr_registry_core::PLUGIN_KIND)?;
    Some(plugin.to_owned())
}
fn ensure_compatible(package: &Value, kind: &str) -> Result<(), AppError> {
    let compatibility = &package["host"]["compatibility"];
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION")).map_err(invalid)?;
    let minimum = compatibility["min_app_version"]
        .as_str()
        .ok_or_else(|| entry_invalid(kind, "host minimum version missing"))?;
    let version = |error| entry_invalid(kind, format!("host version range is invalid: {error}"));
    let minimum = semver::Version::parse(minimum).map_err(version)?;
    let maximum = compatibility["max_app_version"]
        .as_str()
        .map(semver::Version::parse)
        .transpose()
        .map_err(version)?;
    if current < minimum || maximum.is_some_and(|maximum| current > maximum) {
        return Err(entry_invalid(
            kind,
            "is incompatible with this host version",
        ));
    }
    Ok(())
}
fn source() -> Option<&'static str> {
    option_env!("CADENCR_MANAGED_THEME_INDEX_URL").filter(|url| !url.is_empty())
}
fn cache() -> std::path::PathBuf {
    crate::domain::agents::providers::installed::managed::registry_catalog_cache::path(
        &storage::root(),
        source(),
    )
}
static VERIFIED: VerifiedMemo<Arc<SignedMixedCatalog>> = VerifiedMemo::new();
fn unexpired(catalog: &Arc<SignedMixedCatalog>) -> bool {
    chrono::DateTime::parse_from_rfc3339(&catalog.signed.expires_at)
        .is_ok_and(|expiry| expiry > Utc::now())
}
fn stamp(path: &std::path::Path) -> Result<Option<Stamp>, AppError> {
    Stamp::of(path).map_err(|error| invalid(format!("{}: {error}", path.display())))
}
/// The cached catalog, verified under `trust` once per version.
pub(crate) fn load_verified(
    trust: &ManagedTrustStore,
) -> Result<Arc<SignedMixedCatalog>, AppError> {
    let path = cache();
    let stamp = stamp(&path)?.ok_or_else(|| invalid("catalog has not been fetched yet"))?;
    if let Some(catalog) = VERIFIED
        .recall(&path, &stamp, trust, unexpired)
        .map_err(invalid)?
    {
        return Ok(catalog);
    }
    let index = storage::bounded_json::<SignedMixedCatalog>(&path)?;
    verify(&index, trust, false)?;
    let index = Arc::new(index);
    VERIFIED
        .remember(&path, stamp, trust, index.clone())
        .map_err(invalid)?;
    Ok(index)
}
/// The cached catalog already verified under `trust`, if any: an exact replay
/// of it needs no new signature check.
fn remembered(trust: &ManagedTrustStore) -> Result<Option<Arc<SignedMixedCatalog>>, AppError> {
    let path = cache();
    match stamp(&path)? {
        Some(stamp) => VERIFIED
            .recall(&path, &stamp, trust, unexpired)
            .map_err(invalid),
        None => Ok(None),
    }
}
fn same_envelope(left: &SignedMixedCatalog, right: &SignedMixedCatalog) -> Result<bool, AppError> {
    Ok(left.signature.key_id == right.signature.key_id
        && left.signature.value == right.signature.value
        && serde_json::to_value(&left.signed).map_err(invalid)?
            == serde_json::to_value(&right.signed).map_err(invalid)?)
}
/// Admit `index` as the cached catalog: verified, and never a rollback or an
/// equivocation of the cached one.
pub(crate) fn ingest_trusted(
    index: &SignedMixedCatalog,
    trust: &ManagedTrustStore,
) -> Result<Arc<SignedMixedCatalog>, AppError> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK
        .lock()
        .map_err(|error| invalid(format!("catalog lock failed: {error}")))?;
    let current = remembered(trust)?;
    if let Some(current) = &current {
        if same_envelope(current, index)? {
            return Ok(current.clone());
        }
    }
    verify(index, trust, false)?;
    let previous = match current {
        Some(current) => Some(current),
        None => previous_baseline(trust)?,
    };
    if let Some(previous) = previous {
        let earlier =
            chrono::DateTime::parse_from_rfc3339(&previous.signed.generated_at).map_err(invalid)?;
        let incoming =
            chrono::DateTime::parse_from_rfc3339(&index.signed.generated_at).map_err(invalid)?;
        let prior_payload = serde_json::to_value(&previous.signed).map_err(invalid)?;
        let incoming_payload = serde_json::to_value(&index.signed).map_err(invalid)?;
        if incoming < earlier || incoming == earlier && prior_payload != incoming_payload {
            return Err(invalid(
                "catalog rollback or same-time equivocation rejected",
            ));
        }
        if incoming == earlier
            && previous.signature.key_id == index.signature.key_id
            && previous.signature.value == index.signature.value
        {
            // Both envelopes were authenticated above. Exact payload replay is
            // an idempotent admission, not a newly published catalog revision.
            return admitted(index, trust);
        }
        if incoming > earlier {
            cadencr_registry_core::validate_catalog_continuity(&prior_payload, &incoming_payload)
                .map_err(invalid)?;
        }
    }
    storage::secure(&storage::root())?;
    crate::shared::atomic_file::write_atomic_private(
        &cache(),
        &serde_json::to_string(index).map_err(invalid)?,
    )?;
    admitted(index, trust)
}
/// The cached catalog, authenticated as a baseline (a retired key before its
/// cutoff, or an exact recovery checkpoint); `None` when there is none yet.
fn previous_baseline(
    trust: &ManagedTrustStore,
) -> Result<Option<Arc<SignedMixedCatalog>>, AppError> {
    match storage::bounded_json::<SignedMixedCatalog>(&cache()) {
        Ok(previous) => {
            signature_check("baseline");
            trust
                .authenticate_catalog_baseline(&serde_json::to_value(&previous).map_err(invalid)?)
                .map_err(|error| invalid(error.to_string()))?;
            Ok(Some(Arc::new(previous)))
        }
        Err(error) => match cache().symlink_metadata() {
            Err(missing) if missing.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Ok(_) => Err(error),
            Err(inspect) => Err(invalid(format!(
                "catalog high-water cache cannot be inspected: {inspect}"
            ))),
        },
    }
}
fn admitted(
    index: &SignedMixedCatalog,
    trust: &ManagedTrustStore,
) -> Result<Arc<SignedMixedCatalog>, AppError> {
    let path = cache();
    let admitted = Arc::new(index.clone());
    let stamp = stamp(&path)?.ok_or_else(|| invalid("catalog cache vanished after admission"))?;
    VERIFIED
        .remember(&path, stamp, trust, admitted.clone())
        .map_err(invalid)?;
    Ok(admitted)
}
/// The id and version of a catalog entry `kind`'s installer handles (see
/// [`find_entry`]).
pub fn package_version<'a>(entry: &'a Value, kind: &str) -> Option<(&'a str, &'a str)> {
    let declared = cadencr_registry_core::marketplace_package_kind(entry)?;
    if declared != kind && !(kind == "tab" && cadencr_registry_core::is_tab_package_kind(declared))
    {
        return None;
    }
    let package = &entry["package"][kind];
    Some((package["id"].as_str()?, package["version"].as_str()?))
}
/// The newest compatible version of each `kind` package (a release over a
/// pre-release) among the entries `admit` accepts.
pub fn recommended_for(
    index: &SignedMixedCatalog,
    kind: &str,
    admit: impl Fn(&Value) -> bool,
) -> BTreeMap<String, String> {
    let mut recommended: BTreeMap<&str, (&str, semver::Version)> = BTreeMap::new();
    for entry in cadencr_registry_core::catalog_members(&index.signed.packages) {
        let Some((id, version)) = package_version(entry, kind) else {
            continue;
        };
        if ensure_compatible(&entry["package"], kind).is_err() || !admit(entry) {
            continue;
        }
        let Ok(candidate) = semver::Version::parse(version) else {
            continue;
        };
        if recommended.get(id).is_none_or(|(_, current)| {
            (candidate.pre.is_empty() && !current.pre.is_empty())
                || (candidate.pre.is_empty() == current.pre.is_empty() && candidate > *current)
        }) {
            recommended.insert(id, (version, candidate));
        }
    }
    recommended
        .into_iter()
        .map(|(id, (version, _))| (id.into(), version.into()))
        .collect()
}
pub use super::download::{download, download_archive};

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    type Checks = std::collections::HashMap<std::path::PathBuf, usize>;
    fn checks() -> &'static std::sync::Mutex<Checks> {
        static CHECKS: std::sync::OnceLock<std::sync::Mutex<Checks>> = std::sync::OnceLock::new();
        CHECKS.get_or_init(Default::default)
    }
    pub(super) fn count_signature_check() {
        *checks().lock().unwrap().entry(storage::root()).or_default() += 1;
    }
    /// Catalog signature checks done so far under storage root `root`.
    pub(crate) fn signature_checks(root: &std::path::Path) -> usize {
        checks().lock().unwrap().get(root).copied().unwrap_or(0)
    }
    use crate::domain::agents::providers::installed::managed::trust::{
        test_support::signed_plugin_catalog, TrustedIndexKey,
    };
    use base64::Engine as _;
    use ed25519_dalek::{Signer as _, SigningKey};
    pub(crate) fn signed() -> (SignedMixedCatalog, ManagedTrustStore) {
        let now = Utc::now();
        let payload = serde_json::json!({"schema_version":2,"generated_at":(now-chrono::Duration::minutes(1)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),"expires_at":(now+chrono::Duration::hours(1)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),"packages":[{"kind":"theme","package":{"theme":{"id":"midnight","name":"Midnight","description":"Dark theme","version":"1.0.0","repository":"https://github.com/acme/themes","license":"MIT","document_version":1,"distribution":{"archive":"https://github.com/acme/themes/releases/download/v1/theme.tar.gz","sha256":"a".repeat(64)}},"host":{"publisher":"acme","compatibility":{"min_app_version":"0.1.0"}}}}]});
        let key = SigningKey::from_bytes(&[19; 32]);
        let bytes =
            cadencr_registry_core::validate_catalog_payload_at(&payload, false, now).unwrap();
        let envelope = serde_json::json!({"signed":payload,"signature":{"algorithm":"ed25519","key_id":"test","value":base64::engine::general_purpose::STANDARD.encode(key.sign(&bytes).to_bytes())}});
        (
            serde_json::from_value(envelope).unwrap(),
            ManagedTrustStore::new([
                TrustedIndexKey::new("test", key.verifying_key().to_bytes()).unwrap()
            ]),
        )
    }

    #[test]
    fn a_page_names_the_plugin_that_publishes_it() {
        let (mut index, _) = signed();
        let part = |kind: &str, id: &str| serde_json::json!({"kind":kind,"package":{"tab":{"id":id,"version":"1.0.0"}}});
        index.signed.packages = vec![
            part("page", "alone"),
            serde_json::json!({"kind":"plugin","package":{
                "plugin":{"id":"suite","version":"1.0.0"},
                "contributes":[part("tab", "suite-tab"), part("page", "suite-page")]}}),
        ];
        let owner = |id, version| owning_plugin(&index, id, version, "tab");
        assert_eq!(owner("suite-page", "1.0.0").as_deref(), Some("suite"));
        assert_eq!(owner("suite-tab", "1.0.0").as_deref(), Some("suite"));
        assert_eq!(owner("suite-page", "2.0.0"), None);
        assert_eq!(owner("alone", "1.0.0"), None);
    }
    pub(crate) fn rotation_trust(
        cutoff: chrono::DateTime<Utc>,
        revoked: bool,
        catalog_checkpoints: Vec<String>,
        policy_checkpoints: Vec<String>,
    ) -> ManagedTrustStore {
        rotation_trust_with(
            cutoff,
            revoked,
            &[
                ("recovery_catalog_sha256", catalog_checkpoints),
                ("recovery_theme_policy_sha256", policy_checkpoints),
            ],
        )
    }
    /// Root-signed trust generation 2: `current-b` (seed 23) active, `test`
    /// (seed 19) retired at `cutoff` (or revoked), with the given recovery
    /// checkpoint lists (`recovery_tab_policy_sha256`, …); empty ones are
    /// omitted, except the always-present catalog list.
    pub(crate) fn rotation_trust_with(
        cutoff: chrono::DateTime<Utc>,
        revoked: bool,
        checkpoints: &[(&str, Vec<String>)],
    ) -> ManagedTrustStore {
        let public = |seed| {
            base64::engine::general_purpose::STANDARD.encode(
                SigningKey::from_bytes(&[seed; 32])
                    .verifying_key()
                    .to_bytes(),
            )
        };
        let mut keys =
            vec![serde_json::json!({"key_id":"current-b", "public_key_base64":public(23)})];
        if !revoked {
            keys.push(serde_json::json!({"key_id":"test","public_key_base64":public(19),"retired_at":cutoff.to_rfc3339()}));
        }
        let mut payload = serde_json::json!({"schema_version":1,"kind":"registry-trust","generation":2,"keys":keys,"revoked_key_ids":if revoked {vec!["test"]} else {vec![]},"recovery_catalog_sha256":[]});
        for (field, digests) in checkpoints {
            if !digests.is_empty() {
                payload[*field] = serde_json::json!(digests);
            }
        }
        let root = SigningKey::from_bytes(&[99; 32]);
        let bytes = [
            b"cadencr.registry.trust.v1\0".as_slice(),
            cadencr_registry_core::canonical_json_bytes(&payload).as_slice(),
        ]
        .concat();
        let envelope = serde_json::json!({"signed":payload,"signature":{"algorithm":"ed25519","key_id":"offline-root","value":base64::engine::general_purpose::STANDARD.encode(root.sign(&bytes).to_bytes())}});
        ManagedTrustStore::from_registry_trust(
            cadencr_registry_core::verify_registry_trust_manifest()
                .bytes(&serde_json::to_vec(&envelope).unwrap())
                .root_public_key(root.verifying_key().as_bytes())
                .root_key_id("offline-root")
                .call()
                .unwrap(),
        )
        .unwrap()
    }
    fn resign_b(mut index: SignedMixedCatalog) -> SignedMixedCatalog {
        index.signature.key_id = "current-b".into();
        index.signature.value = base64::engine::general_purpose::STANDARD.encode(
            SigningKey::from_bytes(&[23; 32])
                .sign(&cadencr_registry_core::canonical_json_bytes(
                    &serde_json::to_value(&index.signed).unwrap(),
                ))
                .to_bytes(),
        );
        index
    }
    #[test]
    fn retired_key_catalog_migrates_to_b_and_equal_payload_resigning_replaces_signature() {
        let (old, original) = signed();
        ingest_trusted(&old, &original).unwrap();
        let trust = rotation_trust(Utc::now(), false, vec![], vec![]);
        assert!(verify(&old, &trust, false).is_err());
        assert!(verify(&old, &trust, true).is_ok());
        let renewed = resign_b(old.clone());
        ingest_trusted(&renewed, &trust).unwrap();
        let cached: SignedMixedCatalog = storage::bounded_json(&cache()).unwrap();
        assert_eq!(cached.signature.key_id, "current-b");
        assert_eq!(cached.signature.value, renewed.signature.value);
        assert_eq!(
            serde_json::to_value(&cached.signed).unwrap(),
            serde_json::to_value(&old.signed).unwrap()
        );
        verify(&cached, &trust, false).unwrap();
        let mut newer = renewed.clone();
        newer.signed.generated_at = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let newer = resign_b(newer);
        ingest_trusted(&newer, &trust).unwrap();
        assert!(
            ingest_trusted(&renewed, &trust).is_err(),
            "rotation cannot erase publication high-water"
        );
    }
    #[test]
    fn compromised_catalog_migration_requires_exact_root_checkpoint_never_current_authority() {
        let (old, original) = signed();
        ingest_trusted(&old, &original).unwrap();
        let before = std::fs::read(cache()).unwrap();
        let renewed = resign_b(old.clone());
        let denied = rotation_trust(Utc::now(), true, vec![], vec![]);
        assert!(ingest_trusted(&renewed, &denied).is_err());
        assert_eq!(std::fs::read(cache()).unwrap(), before);
        let digest = cadencr_registry_core::VerifiedRegistryTrust::catalog_digest(
            &serde_json::to_value(&old).unwrap(),
        );
        let approved = rotation_trust(Utc::now(), true, vec![digest], vec![]);
        assert!(verify(&old, &approved, false).is_err());
        assert!(
            verify(&old, &approved, true).is_err(),
            "checkpoint is not receipt authority"
        );
        ingest_trusted(&renewed, &approved).unwrap();
        let cached: SignedMixedCatalog = storage::bounded_json(&cache()).unwrap();
        verify(&cached, &approved, false).unwrap();
        assert_eq!(cached.signature.key_id, "current-b");
    }
    fn coded(error: AppError) -> (&'static str, String) {
        match error {
            AppError::Coded { code, message, .. } => (code, message),
            other => panic!("expected a coded error, got {other:?}"),
        }
    }
    #[test]
    fn shared_catalog_errors_name_the_extension_kind_they_concern() {
        let (index, trust) = signed();
        for (kind, code, noun) in [
            ("tab", "MANAGED_TAB_INVALID", "custom tab"),
            ("lsp", "LSP_PACKAGE_INVALID", "LSP server"),
            ("theme", "MANAGED_THEME_INVALID", "theme"),
        ] {
            let (actual, message) =
                coded(resolve_kind(&index, "graph", "9.9.9", kind).unwrap_err());
            assert_eq!(actual, code);
            assert!(message.starts_with(noun), "{message}");
        }
        let mut incompatible = index.clone();
        incompatible.signed.packages[0]["kind"] = "tab".into();
        incompatible.signed.packages[0]["package"]["tab"] =
            incompatible.signed.packages[0]["package"]["theme"].take();
        incompatible.signed.packages[0]["package"]["host"]["compatibility"]["min_app_version"] =
            "999.0.0".into();
        let (code, message) =
            coded(resolve_kind(&incompatible, "midnight", "1.0.0", "tab").unwrap_err());
        assert_eq!(code, "MANAGED_TAB_INVALID");
        assert!(message.starts_with("custom tab"), "{message}");
        // The catalog itself belongs to no single kind.
        let mut legacy = index;
        legacy.signed.schema_version = 1;
        let (code, message) = coded(verify(&legacy, &trust, false).unwrap_err());
        assert_eq!(code, "MARKETPLACE_CATALOG_INVALID");
        assert!(!message.contains("theme"), "{message}");
    }
    #[test]
    fn an_unusable_trust_is_reported_as_its_cause_not_as_a_bad_signature() {
        let (catalog, _) = signed();
        assert!(matches!(
            verify(&catalog, &ManagedTrustStore::test_unusable(), false),
            Err(AppError::Coded {
                code: "PINNED_TRUST_CONFIGURATION_INVALID",
                ..
            })
        ));
    }
    #[test]
    fn plugin_members_resolve_like_standalone_entries() {
        let (_, index) = signed_plugin_catalog();
        let theme_entry = resolve_kind(&index, "acme-agent-theme", "1.2.3", "theme").unwrap();
        assert_eq!(theme_entry["theme"]["id"], "acme-agent-theme");
    }
    #[test]
    fn signed_mixed_catalog_rejects_tampering_unknown_keys_expiry_and_acp_payloads() {
        let (index, trust) = signed();
        verify(&index, &trust, false).unwrap();
        assert!(resolve_kind(&index, "midnight", "1.0.0", "theme").is_ok());
        assert!(verify(&index, &ManagedTrustStore::default(), false).is_err());
        let mut tampered = index.clone();
        tampered.signed.packages[0]["package"]["theme"]["name"] = serde_json::json!("tampered");
        assert!(verify(&tampered, &trust, false).is_err());
        let mut expired = index.clone();
        expired.signed.expires_at = (Utc::now() - chrono::Duration::hours(1))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        assert!(verify(&expired, &trust, false).is_err());
        let mut acp = index;
        acp.signed.packages[0]["package"]["theme"]["command"] = serde_json::json!("evil");
        assert!(verify(&acp, &trust, false).is_err());
    }
    #[test]
    fn recommendation_ignores_provider_entries_and_prefers_compatible_stable_versions() {
        let (mut index, _) = signed();
        let template = index.signed.packages[0].clone();
        index.signed.packages.clear();
        for n in 0..1_000 {
            index
                .signed
                .packages
                .push(serde_json::json!({"kind":"provider", "package":{"id":n}}));
        }
        for version in ["1.0.0", "2.0.0-beta.1", "1.5.0", "1.4.0", "3.0.0"] {
            let mut entry = template.clone();
            entry["package"]["theme"]["version"] = version.into();
            if version == "3.0.0" {
                entry["package"]["host"]["compatibility"]["min_app_version"] = "999.0.0".into();
            }
            index.signed.packages.push(entry);
        }
        let recommendations = recommended_for(&index, "theme", |_| true);
        assert_eq!(recommendations.len(), 1);
        assert_eq!(recommendations.values().next().unwrap(), "1.5.0");
    }
    #[test]
    fn exact_authenticated_replay_is_idempotent_but_equivocation_and_rollback_are_rejected() {
        let (index, trust) = signed();
        ingest_trusted(&index, &trust).unwrap();
        let before = std::fs::read(cache()).unwrap();
        let modified = std::fs::metadata(cache()).unwrap().modified().unwrap();
        #[cfg(unix)]
        let inode = {
            use std::os::unix::fs::MetadataExt as _;
            std::fs::metadata(cache()).unwrap().ino()
        };
        ingest_trusted(&index, &trust).unwrap();
        assert_eq!(std::fs::read(cache()).unwrap(), before);
        assert_eq!(
            std::fs::metadata(cache()).unwrap().modified().unwrap(),
            modified
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            assert_eq!(std::fs::metadata(cache()).unwrap().ino(), inode);
        }
        let key = SigningKey::from_bytes(&[19; 32]);
        for rollback in [false, true] {
            let mut conflicting = index.clone();
            if rollback {
                let earlier = chrono::DateTime::parse_from_rfc3339(&index.signed.generated_at)
                    .unwrap()
                    - chrono::Duration::seconds(1);
                conflicting.signed.generated_at =
                    earlier.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            } else {
                conflicting.signed.packages[0]["package"]["theme"]["name"] =
                    "Conflicting name".into();
            }
            conflicting.signature.value = base64::engine::general_purpose::STANDARD.encode(
                key.sign(&cadencr_registry_core::canonical_json_bytes(
                    &serde_json::to_value(&conflicting.signed).unwrap(),
                ))
                .to_bytes(),
            );
            verify(&conflicting, &trust, false).unwrap();
            assert!(ingest_trusted(&conflicting, &trust).is_err());
            assert_eq!(std::fs::read(cache()).unwrap(), before);
        }
        let mut unauthenticated = index.clone();
        unauthenticated.signature.value = "invalid".into();
        assert!(ingest_trusted(&unauthenticated, &trust).is_err());
        let mut expired = index;
        expired.signed.generated_at = (Utc::now() - chrono::Duration::hours(2))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        expired.signed.expires_at = (Utc::now() - chrono::Duration::hours(1))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        expired.signature.value = base64::engine::general_purpose::STANDARD.encode(
            key.sign(&cadencr_registry_core::canonical_json_bytes(
                &serde_json::to_value(&expired.signed).unwrap(),
            ))
            .to_bytes(),
        );
        verify(&expired, &trust, true).unwrap();
        let expired_bytes = serde_json::to_string(&expired).unwrap();
        crate::shared::atomic_file::write_atomic_private(&cache(), &expired_bytes).unwrap();
        assert!(
            ingest_trusted(&expired, &trust).is_err(),
            "exact replay must still be current"
        );
        assert_eq!(std::fs::read_to_string(cache()).unwrap(), expired_bytes);
    }
    #[test]
    fn cached_signed_history_rejects_same_version_mutation_and_removal() {
        let (index, trust) = signed();
        ingest_trusted(&index, &trust).unwrap();
        let key = SigningKey::from_bytes(&[19; 32]);
        for mutate in [false, true] {
            let mut newer = index.clone();
            newer.signed.generated_at =
                Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            if mutate {
                newer.signed.packages[0]["package"]["theme"]["distribution"]["sha256"] =
                    "b".repeat(64).into();
            } else {
                newer.signed.packages.clear();
            }
            newer.signature.value = base64::engine::general_purpose::STANDARD.encode(
                key.sign(&cadencr_registry_core::canonical_json_bytes(
                    &serde_json::to_value(&newer.signed).unwrap(),
                ))
                .to_bytes(),
            );
            assert!(ingest_trusted(&newer, &trust).is_err());
            let retained: SignedMixedCatalog = storage::bounded_json(&cache()).unwrap();
            assert_eq!(
                serde_json::to_value(retained.signed).unwrap(),
                serde_json::to_value(&index.signed).unwrap()
            );
        }
        #[cfg(unix)]
        {
            std::fs::rename(cache(), cache().with_extension("saved")).unwrap();
            std::os::unix::fs::symlink(storage::root().join("missing-catalog"), cache()).unwrap();
            assert!(ingest_trusted(&index, &trust).is_err());
            assert!(cache().symlink_metadata().unwrap().file_type().is_symlink());
        }
    }
}
