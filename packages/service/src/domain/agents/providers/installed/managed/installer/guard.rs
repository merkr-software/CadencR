use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::verification::verify_receipt_trust;
use super::ManagedStorage;
use crate::domain::agents::providers::installed::managed::blocklist::load_enforced_blocklist;
use crate::domain::agents::providers::installed::managed::history::{
    read_state, ManagedProviderState,
};
use crate::domain::agents::providers::installed::managed::quarantine::{
    append as quarantine, ManagedFailureStage,
};
use crate::domain::agents::providers::installed::managed::receipt::{
    hash_regular_file, read_receipt, receipt_path, verify_payload_manifest, ManagedPackageReceipt,
    ManagedRevision,
};
use crate::domain::agents::providers::installed::managed::trust::pinned_index_trust_store;
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ManagedLaunchGuardCode {
    StateInvalid,
    ReceiptInvalid,
    RevisionInactive,
    ProviderDisabled,
    PayloadTampered,
    ProviderBlocked,
    BlocklistInvalid,
    TrustInvalid,
}

impl ManagedLaunchGuardCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::StateInvalid => "MANAGED_STATE_INVALID",
            Self::ReceiptInvalid => "MANAGED_RECEIPT_INVALID",
            Self::RevisionInactive => "MANAGED_REVISION_INACTIVE",
            Self::ProviderDisabled => "MANAGED_PROVIDER_DISABLED",
            Self::PayloadTampered => "MANAGED_PAYLOAD_TAMPERED",
            Self::ProviderBlocked => "MANAGED_PROVIDER_BLOCKED",
            Self::BlocklistInvalid => "MANAGED_BLOCKLIST_INVALID",
            Self::TrustInvalid => "MANAGED_TRUST_INVALID",
        }
    }

    /// Whether `code` is a refusal the user asked for by removing or disabling
    /// the provider. That is already in the install history and says nothing
    /// about the package, so it is no quarantine evidence.
    pub(crate) fn is_user_refusal(code: &str) -> bool {
        [Self::RevisionInactive, Self::ProviderDisabled]
            .iter()
            .any(|refusal| refusal.as_str() == code)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedLaunchGuardError {
    pub code: ManagedLaunchGuardCode,
    pub message: String,
}

impl std::fmt::Display for ManagedLaunchGuardError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for ManagedLaunchGuardError {}

/// Classify host-managed paths before choosing the stricter process policy.
/// Any lexical path below the managed root counts, including malformed layouts,
/// so callers fail closed through [`verify_managed_launch`].
pub fn is_managed_executable(executable: &Path) -> bool {
    executable.starts_with(ManagedStorage::production().root())
}

pub(crate) fn is_managed_executable_in(storage: &ManagedStorage, executable: &Path) -> bool {
    executable.starts_with(storage.root())
}

pub(crate) fn verify_managed_launch_in(
    storage: &ManagedStorage,
    executable: &Path,
) -> Result<(), ManagedLaunchGuardError> {
    let Some((provider_id, revision, relative)) = parse_managed_executable(storage, executable)?
    else {
        return Ok(());
    };
    let result =
        verify_active_managed_launch(storage, executable, &provider_id, &revision, &relative);
    if let Some(error) = result
        .as_ref()
        .err()
        .filter(|error| !ManagedLaunchGuardCode::is_user_refusal(error.code.as_str()))
    {
        if let Err(record_error) = quarantine(
            storage,
            &provider_id,
            &revision.version,
            Some(&revision.digest),
            ManagedFailureStage::Launch,
            error.code.as_str(),
        ) {
            return Err(guard(
                error.code,
                format!(
                    "{}; durable quarantine evidence could not be saved: {record_error}",
                    error.message
                ),
            ));
        }
    }
    result
}

fn verify_active_managed_launch(
    storage: &ManagedStorage,
    executable: &Path,
    provider_id: &str,
    revision: &ManagedRevision,
    relative: &Path,
) -> Result<(), ManagedLaunchGuardError> {
    let state_path = storage.state_path(provider_id).map_err(guard_state)?;
    let state = read_state(&state_path, provider_id).map_err(guard_state)?;
    check_activation(&state, revision)?;
    verify_launch_receipt(storage, executable, provider_id, revision, relative)
}

/// The runtime registry is fixed at startup, so after an update or a rollback
/// this process still launches the revision it started with. That revision
/// stays launchable until the restart that applies the change; it still goes
/// through every receipt, payload, trust and blocklist check.
fn check_activation(
    state: &ManagedProviderState,
    revision: &ManagedRevision,
) -> Result<(), ManagedLaunchGuardError> {
    let provider_id = &state.provider_id;
    let active = state.active.as_ref().ok_or_else(|| {
        guard(
            ManagedLaunchGuardCode::RevisionInactive,
            format!("managed provider {provider_id} is removed"),
        )
    })?;
    if &active.revision != revision && !state.was_active_since_removal(revision) {
        return Err(guard(
            ManagedLaunchGuardCode::RevisionInactive,
            format!("managed provider {provider_id} revision is no longer active"),
        ));
    }
    if !active.enabled {
        return Err(guard(
            ManagedLaunchGuardCode::ProviderDisabled,
            format!("managed provider {provider_id} is disabled"),
        ));
    }
    Ok(())
}

fn verify_launch_receipt(
    storage: &ManagedStorage,
    executable: &Path,
    provider_id: &str,
    revision: &ManagedRevision,
    relative: &Path,
) -> Result<(), ManagedLaunchGuardError> {
    let payload = storage
        .payload_dir(provider_id, revision)
        .map_err(guard_receipt)?;
    let receipt =
        read_receipt(&receipt_path(&payload).map_err(guard_receipt)?).map_err(guard_receipt)?;
    if Path::new(&receipt.executable) != relative {
        return Err(guard(
            ManagedLaunchGuardCode::ReceiptInvalid,
            "managed executable does not match its immutable receipt",
        ));
    }
    let canonical_payload = std::fs::canonicalize(&payload).map_err(|error| {
        guard(
            ManagedLaunchGuardCode::PayloadTampered,
            format!("resolve managed payload: {error}"),
        )
    })?;
    let canonical_executable = std::fs::canonicalize(executable).map_err(|error| {
        guard(
            ManagedLaunchGuardCode::PayloadTampered,
            format!("resolve managed executable: {error}"),
        )
    })?;
    if !canonical_executable.starts_with(&canonical_payload) {
        return Err(guard(
            ManagedLaunchGuardCode::PayloadTampered,
            "managed executable resolves outside its immutable payload",
        ));
    }
    verify_payload_manifest(&payload, &receipt.payload_files).map_err(guard_tampered)?;
    let actual = hash_regular_file(executable).map_err(guard_tampered)?;
    if actual != receipt.executable_sha256 {
        return Err(guard(
            ManagedLaunchGuardCode::PayloadTampered,
            format!("managed executable for {provider_id} failed its receipt hash"),
        ));
    }
    verify_receipt_trust(&receipt, &pinned_index_trust_store()).map_err(|error| {
        guard(
            ManagedLaunchGuardCode::TrustInvalid,
            format!("managed receipt trust verification failed: {error}"),
        )
    })?;
    check_cached_blocklist(storage, &receipt)
}

fn check_cached_blocklist(
    storage: &ManagedStorage,
    receipt: &ManagedPackageReceipt,
) -> Result<(), ManagedLaunchGuardError> {
    let blocklist = load_enforced_blocklist(
        &storage.blocklist_cache_path(),
        &pinned_index_trust_store(),
        chrono::Utc::now(),
    )
    .map_err(|error| guard(ManagedLaunchGuardCode::BlocklistInvalid, error.message))?;
    let blocked = blocklist
        .blocked_reason(
            &receipt.agent.id,
            &receipt.agent.version,
            &receipt.archive_sha256,
        )
        .map_err(|error| guard(ManagedLaunchGuardCode::BlocklistInvalid, error.message))?;
    if let Some(reason) = blocked {
        return Err(guard(
            ManagedLaunchGuardCode::ProviderBlocked,
            format!("managed provider {} is blocked: {reason}", receipt.agent.id),
        ));
    }
    Ok(())
}

pub(super) fn parse_managed_executable(
    storage: &ManagedStorage,
    executable: &Path,
) -> Result<Option<(String, ManagedRevision, PathBuf)>, ManagedLaunchGuardError> {
    let Ok(relative) = executable.strip_prefix(storage.root()) else {
        return Ok(None);
    };
    let components: Vec<_> = relative.components().collect();
    if components.len() < 5 || components[3].as_os_str() != "payload" {
        return Err(guard(
            ManagedLaunchGuardCode::ReceiptInvalid,
            "managed executable path has an invalid storage layout",
        ));
    }
    let string = |index: usize| {
        components[index]
            .as_os_str()
            .to_str()
            .map(str::to_string)
            .ok_or_else(|| {
                guard(
                    ManagedLaunchGuardCode::ReceiptInvalid,
                    "managed path is not UTF-8",
                )
            })
    };
    let provider_id = string(0)?;
    let revision = ManagedRevision {
        version: string(1)?,
        digest: string(2)?,
    };
    let executable_relative = components[4..].iter().collect();
    Ok(Some((provider_id, revision, executable_relative)))
}

fn guard(code: ManagedLaunchGuardCode, message: impl Into<String>) -> ManagedLaunchGuardError {
    ManagedLaunchGuardError {
        code,
        message: message.into(),
    }
}

fn guard_state(error: AppError) -> ManagedLaunchGuardError {
    guard(ManagedLaunchGuardCode::StateInvalid, error.to_string())
}

fn guard_receipt(error: AppError) -> ManagedLaunchGuardError {
    guard(ManagedLaunchGuardCode::ReceiptInvalid, error.to_string())
}

fn guard_tampered(error: AppError) -> ManagedLaunchGuardError {
    guard(ManagedLaunchGuardCode::PayloadTampered, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::providers::installed::managed::history::{
        write_state, ManagedActiveRevision, ManagedHistoryAction,
    };
    use crate::domain::agents::providers::installed::managed::installer::tests::staged_receipt;
    use crate::domain::agents::providers::installed::managed::quarantine::records;

    #[test]
    fn local_executables_are_outside_the_managed_guard() {
        let directory = tempfile::tempdir().unwrap();
        let storage = ManagedStorage::new(directory.path().join("managed"));
        assert!(verify_managed_launch_in(&storage, &directory.path().join("local-agent")).is_ok());
    }

    fn revision(version: &str) -> ManagedRevision {
        ManagedRevision {
            version: version.into(),
            digest: "a".repeat(64),
        }
    }

    fn active(version: &str, enabled: bool) -> Option<ManagedActiveRevision> {
        Some(ManagedActiveRevision {
            revision: revision(version),
            enabled,
        })
    }

    /// The refusal of `version` against `state`, as the running process sees it.
    fn refusal(state: &ManagedProviderState, version: &str) -> Option<ManagedLaunchGuardCode> {
        check_activation(state, &revision(version))
            .err()
            .map(|error| error.code)
    }

    #[test]
    fn a_superseded_revision_stays_launchable_until_restart() {
        let mut state = ManagedProviderState::empty("acme-agent");
        state.transition(ManagedHistoryAction::Installed, active("1.0.0", true));
        state.transition(ManagedHistoryAction::Updated, active("1.1.0", true));
        assert_eq!(refusal(&state, "1.0.0"), None);
        assert_eq!(refusal(&state, "1.1.0"), None);
        assert_eq!(
            refusal(&state, "0.9.0"),
            Some(ManagedLaunchGuardCode::RevisionInactive),
            "a revision that never ran here is not launchable"
        );
        let other_build = ManagedRevision {
            digest: "b".repeat(64),
            ..revision("1.0.0")
        };
        assert!(
            check_activation(&state, &other_build).is_err(),
            "the same version from another archive never ran here"
        );

        state.transition(ManagedHistoryAction::Disabled, active("1.1.0", false));
        assert_eq!(
            refusal(&state, "1.0.0"),
            Some(ManagedLaunchGuardCode::ProviderDisabled)
        );
    }

    /// Staying launchable skips no check on the package itself.
    #[test]
    fn a_superseded_revision_is_still_verified() {
        let directory = tempfile::tempdir().unwrap();
        let storage = ManagedStorage::new(directory.path().join("managed"));
        let (_staging, receipt) = staged_receipt(&storage);
        let superseded = receipt.revision();
        let mut state = ManagedProviderState::empty("acme-agent");
        state.transition(
            ManagedHistoryAction::Installed,
            Some(ManagedActiveRevision {
                revision: superseded.clone(),
                enabled: true,
            }),
        );
        state.transition(ManagedHistoryAction::Updated, active("9.0.0", true));
        write_state(&storage.state_path("acme-agent").unwrap(), &state).unwrap();
        let executable = storage
            .payload_dir("acme-agent", &superseded)
            .unwrap()
            .join(&receipt.executable);
        let launch = || {
            verify_managed_launch_in(&storage, &executable)
                .unwrap_err()
                .code
        };

        // The fixture is signed by a key this build does not pin.
        assert_eq!(launch(), ManagedLaunchGuardCode::TrustInvalid);
        std::fs::write(&executable, b"tampered").unwrap();
        assert_eq!(launch(), ManagedLaunchGuardCode::PayloadTampered);
    }

    #[test]
    fn removal_ends_every_earlier_revision_even_after_a_reinstall() {
        let mut state = ManagedProviderState::empty("acme-agent");
        state.transition(ManagedHistoryAction::Installed, active("1.0.0", true));
        state.transition(ManagedHistoryAction::Removed, None);
        assert_eq!(
            refusal(&state, "1.0.0"),
            Some(ManagedLaunchGuardCode::RevisionInactive)
        );
        state.transition(ManagedHistoryAction::Installed, active("2.0.0", true));
        assert_eq!(
            refusal(&state, "1.0.0"),
            Some(ManagedLaunchGuardCode::RevisionInactive)
        );
    }

    #[test]
    fn only_package_failures_are_quarantined_and_repeats_keep_one_record() {
        let directory = tempfile::tempdir().unwrap();
        let storage = ManagedStorage::new(directory.path().join("managed"));
        let payload = storage
            .payload_dir("acme-agent", &revision("1.2.3"))
            .unwrap();
        std::fs::create_dir_all(payload.join("bin")).unwrap();
        let executable = payload.join("bin/acme-agent");
        std::fs::write(&executable, b"agent").unwrap();
        let state_path = storage.state_path("acme-agent").unwrap();
        let mut state = ManagedProviderState::empty("acme-agent");
        state.transition(ManagedHistoryAction::Installed, active("1.2.3", false));
        write_state(&state_path, &state).unwrap();

        let error = verify_managed_launch_in(&storage, &executable).unwrap_err();
        assert_eq!(error.code, ManagedLaunchGuardCode::ProviderDisabled);
        assert!(records(&storage, "acme-agent").unwrap().is_empty());

        state.transition(ManagedHistoryAction::Enabled, active("1.2.3", true));
        write_state(&state_path, &state).unwrap();
        for _ in 0..3 {
            let error = verify_managed_launch_in(&storage, &executable).unwrap_err();
            assert_eq!(error.code, ManagedLaunchGuardCode::ReceiptInvalid);
        }
        let quarantines = records(&storage, "acme-agent").unwrap();
        assert_eq!(quarantines.len(), 1);
        assert_eq!(quarantines[0].stage, ManagedFailureStage::Launch);
        assert_eq!(quarantines[0].code, "MANAGED_RECEIPT_INVALID");
    }
}
