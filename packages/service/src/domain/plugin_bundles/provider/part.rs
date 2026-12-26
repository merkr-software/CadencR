//! A provider connector built as one part of a plugin (`plugin_bundles`).
//!
//! Same scaffold and executable contract as a workspace of its own, without
//! the project: the plugin's folder is the project. The descriptor is committed
//! with the part, so it names the build relative to the folder and holds on
//! every machine; [`register`] writes this machine's copy in the host's
//! `providers/`, read at the next start. [`refresh`] brings that copy up to
//! date then, so an edit of the part's descriptor counts like a new build does.

use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use cadencr_plugin_core::provider_binary_path;

use super::{scaffold, workspace};
use crate::domain::agents::providers::installed::descriptor::{
    HostInstallationSpec, LocalAssetsSpec, LocalExecutableSpec, ProviderDescriptor,
};
use crate::domain::agents::providers::installed::installation::HostInstallation;
use crate::domain::agents::providers::installed::loader::check_identity;
use crate::domain::agents::providers::installed::{descriptors_dir, lifecycle, startup_load};
use crate::domain::agents::providers::provider_registry;
use crate::error::AppError;
use crate::shared::atomic_file::write_atomic;

/// What a provider part is on this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PartState {
    /// It cannot run as it is, restarted or not; why.
    Invalid(String),
    /// Its build output does not exist yet.
    NotBuilt,
    /// Built, but unknown to this machine's Cadencr.
    NotRegistered,
    /// Registered and turned off in the providers settings.
    Off,
    /// Registered, rebuilt or described anew since Cadencr started.
    RestartRequired,
    Ready,
}

/// 400 `INVALID_PROVIDER_DISPLAY_NAME` for a name a provider may not have.
pub fn check_name(name: &str) -> Result<(), AppError> {
    workspace::validate_display_name(name).map(drop)
}

/// Whether provider `id` could be registered here.
pub fn is_id_free(id: &str) -> Result<bool, AppError> {
    let active = provider_registry().provider_ids();
    match lifecycle::ensure_descriptor_id_available(&descriptors_dir(), id, &active) {
        Ok(()) => Ok(true),
        Err(AppError::Coded { code, .. }) if code == lifecycle::PROVIDER_ALREADY_INSTALLED => {
            Ok(false)
        }
        Err(error) => Err(error),
    }
}

/// Write the connector's scaffold and its descriptor `<id>.json` into the
/// existing folder `directory`.
pub fn write(directory: &Path, id: &str, name: &str) -> Result<(), AppError> {
    let relative = provider_binary_path();
    scaffold::write(directory, id, name, &relative)?;
    let mut descriptor = workspace::descriptor(id, name, directory, &relative);
    descriptor.installation.assets = None;
    let mut json = serde_json::to_string_pretty(&descriptor)
        .map_err(|error| AppError::internal(format!("serialize provider descriptor: {error}")))?;
    json.push('\n');
    write_atomic(&directory.join(format!("{id}.json")), &json)
}

/// Make the part at `directory`, described by `descriptor_path`, one of this
/// machine's providers. It answers from the next start on. 409
/// `PROVIDER_ALREADY_INSTALLED` when the id is taken.
pub async fn register(directory: &Path, descriptor_path: &Path) -> Result<(), AppError> {
    let descriptor = read(descriptor_path).map_err(invalid)?;
    let active = provider_registry().provider_ids();
    let copy = host_copy(directory, descriptor, None);
    lifecycle::install_descriptor(&descriptors_dir(), copy, &active).await
}

/// Bring this machine's copy of the part's descriptor up to date, before the
/// providers are loaded. Nothing to do for a part this machine did not
/// register.
pub async fn refresh(directory: &Path, descriptor_path: &Path) -> Result<(), AppError> {
    let descriptor = read(descriptor_path).map_err(invalid)?;
    let host_path = lifecycle::descriptor_path(&descriptors_dir(), &descriptor.agent.id)?;
    if !host_path.is_file() {
        return Ok(());
    }
    let host = read(&host_path).map_err(invalid)?;
    if !runs_from(&host, directory) {
        return Ok(());
    }
    let copy = host_copy(directory, descriptor, Some(&host));
    if same(&copy, &host)? {
        return Ok(());
    }
    lifecycle::replace_descriptor(&descriptors_dir(), copy).await
}

/// What this machine's `providers/` holds for the part: its descriptor, run
/// from its folder. Whether it is on, and an environment variable the part
/// leaves out or empty (a key nobody commits), belong to this machine: they come
/// from the copy already there, `host`.
fn host_copy(
    directory: &Path,
    mut descriptor: ProviderDescriptor,
    host: Option<&ProviderDescriptor>,
) -> ProviderDescriptor {
    let part = descriptor.installation.executable.take();
    let (args, mut env) = part.map(|part| (part.args, part.env)).unwrap_or_default();
    let host = host.map(|host| &host.installation);
    for (name, value) in host
        .and_then(|host| host.executable.as_ref())
        .into_iter()
        .flat_map(|executable| &executable.env)
    {
        let set_by_part = env.entry(name.clone()).or_default();
        if set_by_part.is_empty() {
            set_by_part.clone_from(value);
        }
    }
    descriptor.installation = HostInstallationSpec {
        enabled: host.is_none_or(|host| host.enabled),
        executable: Some(LocalExecutableSpec {
            command: built(directory).to_string_lossy().into_owned(),
            args,
            env,
        }),
        assets: Some(LocalAssetsSpec {
            directory: directory.to_string_lossy().into_owned(),
        }),
    };
    descriptor
}

fn runs_from(host: &ProviderDescriptor, directory: &Path) -> bool {
    let executable = host.installation.executable.as_ref();
    executable.is_some_and(|executable| Path::new(&executable.command) == built(directory))
}

fn same(one: &ProviderDescriptor, other: &ProviderDescriptor) -> Result<bool, AppError> {
    let json = |descriptor| {
        serde_json::to_value(descriptor)
            .map_err(|error| AppError::internal(format!("compare provider descriptors: {error}")))
    };
    Ok(json(one)? == json(other)?)
}

fn invalid(reason: String) -> AppError {
    AppError::coded(
        StatusCode::UNPROCESSABLE_ENTITY,
        "PLUGIN_PROVIDER_INVALID",
        reason,
    )
}

/// The state of the part at `directory`, described by `descriptor_path`.
pub fn state(directory: &Path, descriptor_path: &Path) -> PartState {
    let descriptor = match read(descriptor_path) {
        Ok(descriptor) => descriptor,
        Err(reason) => return PartState::Invalid(reason),
    };
    let Ok(built_at) = std::fs::metadata(built(directory)).and_then(|file| file.modified()) else {
        return PartState::NotBuilt;
    };
    let id = descriptor.agent.id.clone();
    let host_path = match lifecycle::descriptor_path(&descriptors_dir(), &id) {
        Ok(path) if path.is_file() => path,
        Ok(_) => return PartState::NotRegistered,
        Err(error) => return PartState::Invalid(error.to_string()),
    };
    let host = match read(&host_path) {
        Ok(host) => host,
        Err(reason) => return PartState::Invalid(reason),
    };
    if !runs_from(&host, directory) {
        return PartState::Invalid(format!(
            "another provider is installed here under the id `{id}`"
        ));
    }
    if !host.installation.enabled {
        return PartState::Off;
    }
    let next = host_copy(directory, descriptor, Some(&host));
    let up_to_date = same(&next, &host);
    if let Some(reason) = refused(next, &host_path) {
        return PartState::Invalid(reason);
    }
    match up_to_date {
        Ok(true) => {}
        Ok(false) => return PartState::RestartRequired,
        Err(error) => return PartState::Invalid(error.to_string()),
    }
    let loaded = startup_load();
    let running = loaded
        .registrable()
        .any(|loaded| loaded.provider_id() == id && loaded.quarantine().is_none());
    if running && loaded.scanned_at.is_some_and(|start| built_at <= start) {
        PartState::Ready
    } else {
        PartState::RestartRequired
    }
}

/// Why `copy` would not run at the next start. What the last start said may have
/// been put right since.
fn refused(copy: ProviderDescriptor, path: &Path) -> Option<String> {
    match HostInstallation::from_descriptor(copy, path) {
        Ok(installation) => installation
            .quarantine()
            .map(|quarantine| quarantine.message.clone()),
        Err(error) => Some(error.message),
    }
}

fn built(directory: &Path) -> PathBuf {
    directory.join(provider_binary_path())
}

fn read(path: &Path) -> Result<ProviderDescriptor, String> {
    let name = path
        .file_name()
        .map_or_else(Default::default, |name| name.to_string_lossy());
    let text = std::fs::read_to_string(path).map_err(|error| format!("{name}: {error}"))?;
    let descriptor: ProviderDescriptor =
        serde_json::from_str(&text).map_err(|error| format!("{name}: {error}"))?;
    descriptor
        .validate()
        .and_then(|()| check_identity(path, &descriptor.agent.id))
        .map_err(|error| format!("{name}: {}", error.message))?;
    Ok(descriptor)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build(directory: &Path) {
        std::fs::write(built(directory), "#!/bin/sh\n").unwrap();
        set_mode(directory, 0o755);
    }

    fn set_mode(directory: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(built(directory), mode).unwrap();
    }

    #[tokio::test]
    async fn a_part_is_built_registered_then_loaded_at_the_next_start() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().canonicalize().unwrap().join("aurora-agent");
        std::fs::create_dir(&directory).unwrap();
        write(&directory, "aurora-agent", "Aurora").unwrap();
        let descriptor = directory.join("aurora-agent.json");
        let text = std::fs::read_to_string(&descriptor).unwrap();
        assert!(!text.contains(root.path().to_str().unwrap()), "{text}");
        assert_eq!(state(&directory, &descriptor), PartState::NotBuilt);

        build(&directory);
        // Exactly what `cadencr plugin validate` checks.
        cadencr_plugin_core::validate_plugin_folder(&directory, &descriptor).unwrap();
        // What this process loaded: nothing.
        assert!(startup_load().installations.is_empty());
        assert_eq!(state(&directory, &descriptor), PartState::NotRegistered);
        assert!(is_id_free("aurora-agent").unwrap());

        register(&directory, &descriptor).await.unwrap();
        assert!(!is_id_free("aurora-agent").unwrap());
        assert_eq!(state(&directory, &descriptor), PartState::RestartRequired);
        let again = register(&directory, &descriptor).await.unwrap_err();
        assert_eq!(again.coded_error_or(""), "PROVIDER_ALREADY_INSTALLED");

        lifecycle::set_descriptor_enabled(&descriptors_dir(), "aurora-agent", false)
            .await
            .unwrap();
        assert_eq!(state(&directory, &descriptor), PartState::Off);

        // Named after another provider than the one it describes.
        let misnamed = directory.join("borealis.json");
        std::fs::copy(&descriptor, &misnamed).unwrap();
        let is_invalid = |path: &Path| matches!(state(&directory, path), PartState::Invalid(_));
        assert!(is_invalid(&misnamed));
        std::fs::write(&descriptor, "{}").unwrap();
        assert!(is_invalid(&descriptor));
        let broken = register(&directory, &descriptor).await.unwrap_err();
        assert_eq!(broken.coded_error_or(""), "PLUGIN_PROVIDER_INVALID");
    }

    /// A built part this machine registered during an earlier run: nothing
    /// asked for the providers of this test's settings yet.
    fn registered_before(root: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let directory = root.canonicalize().unwrap().join("aurora-agent");
        std::fs::create_dir(&directory).unwrap();
        write(&directory, "aurora-agent", "Aurora").unwrap();
        build(&directory);
        let descriptor = directory.join("aurora-agent.json");
        let host = descriptors_dir().join("aurora-agent.json");
        std::fs::create_dir_all(descriptors_dir()).unwrap();
        let copy = host_copy(&directory, read(&descriptor).unwrap(), None);
        std::fs::write(&host, serde_json::to_string(&copy).unwrap()).unwrap();
        (directory, descriptor, host)
    }

    /// `path` with `from` replaced, once.
    fn edit(path: &Path, from: &str, to: &str) {
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains(from), "{text}");
        std::fs::write(path, text.replacen(from, to, 1)).unwrap();
    }

    #[tokio::test]
    async fn an_edited_descriptor_reaches_this_machines_copy_at_the_next_start() {
        let root = tempfile::tempdir().unwrap();
        let (directory, descriptor, host) = registered_before(root.path());
        // What belongs to this machine: a key nobody commits, and the switch.
        let mut own = read(&host).unwrap();
        let executable = own.installation.executable.as_mut().unwrap();
        executable.env.insert("API_KEY".into(), "secret".into());
        std::fs::write(&host, serde_json::to_string(&own).unwrap()).unwrap();
        assert_eq!(state(&directory, &descriptor), PartState::Ready);

        edit(&descriptor, "\"Aurora\"", "\"Borealis\"");
        assert_eq!(state(&directory, &descriptor), PartState::RestartRequired);
        refresh(&directory, &descriptor).await.unwrap();
        assert_eq!(state(&directory, &descriptor), PartState::Ready);
        let copy = read(&host).unwrap();
        assert_eq!(copy.agent.name, "Borealis");
        let env = copy.installation.executable.unwrap().env;
        assert_eq!(env.get("API_KEY").map(String::as_str), Some("secret"));

        lifecycle::set_descriptor_enabled(&descriptors_dir(), "aurora-agent", false)
            .await
            .unwrap();
        edit(&descriptor, "\"Borealis\"", "\"Aurora\"");
        refresh(&directory, &descriptor).await.unwrap();
        let copy = read(&host).unwrap();
        assert_eq!(copy.agent.name, "Aurora");
        assert!(!copy.installation.enabled, "still off");
    }

    #[tokio::test]
    async fn a_variable_the_part_leaves_empty_is_this_machines_to_fill_in() {
        let root = tempfile::tempdir().unwrap();
        let (directory, descriptor, host) = registered_before(root.path());
        let command = r#""command": "bin/provider""#;
        let env = r#""env": { "API_KEY": "", "REGION": "eu" }"#;
        edit(&descriptor, command, &format!("{command}, {env}"));
        refresh(&directory, &descriptor).await.unwrap();

        let mut own = read(&host).unwrap();
        let executable = own.installation.executable.as_mut().unwrap();
        executable.env.insert("API_KEY".into(), "secret".into());
        executable.env.insert("REGION".into(), "us".into());
        std::fs::write(&host, serde_json::to_string(&own).unwrap()).unwrap();
        refresh(&directory, &descriptor).await.unwrap();
        let env = read(&host).unwrap().installation.executable.unwrap().env;
        assert_eq!(env["API_KEY"], "secret");
        assert_eq!(env["REGION"], "eu", "the part says it for every machine");
    }

    /// Restarting would not help: the card says what to fix instead.
    #[tokio::test]
    async fn a_part_that_cannot_run_says_why_until_it_can() {
        let root = tempfile::tempdir().unwrap();
        let (directory, descriptor, _) = registered_before(root.path());
        assert_eq!(state(&directory, &descriptor), PartState::Ready);

        set_mode(&directory, 0o644);
        let refused = state(&directory, &descriptor);
        assert!(
            matches!(&refused, PartState::Invalid(reason) if reason.contains("executable")),
            "{refused:?}"
        );
        set_mode(&directory, 0o755);
        assert_eq!(state(&directory, &descriptor), PartState::Ready);
    }

    #[tokio::test]
    async fn only_a_part_registered_here_is_brought_up_to_date() {
        let root = tempfile::tempdir().unwrap();
        let (directory, descriptor, host) = registered_before(root.path());
        // The same id, run from somewhere else.
        edit(&host, "/aurora-agent/bin/", "/elsewhere/bin/");
        let before = std::fs::read(&host).unwrap();
        refresh(&directory, &descriptor).await.unwrap();
        assert_eq!(std::fs::read(&host).unwrap(), before);

        std::fs::remove_file(&host).unwrap();
        refresh(&directory, &descriptor).await.unwrap();
        assert!(!host.exists(), "registering is the user's choice");
    }

    #[tokio::test]
    async fn a_loaded_part_is_ready_until_it_is_rebuilt() {
        let root = tempfile::tempdir().unwrap();
        let (directory, descriptor, _) = registered_before(root.path());
        assert_eq!(state(&directory, &descriptor), PartState::Ready);

        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(built(&directory))
            .unwrap()
            .set_modified(later)
            .unwrap();
        assert_eq!(state(&directory, &descriptor), PartState::RestartRequired);
    }
}
