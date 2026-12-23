//! Antigravity CLI release detection and self-update (`agy update`).
//!
//! Google publishes no package-registry feed for agy. Its official installer
//! (`install.sh`) names the release server in `DOWNLOAD_BASE_URL` and installs
//! the version of that server's per-platform manifest
//! (`manifests/<platform>.json`), the same server `agy update` queries. The
//! connector reads the server from the installer so a moved server is
//! followed, and fetches with the system `curl` to stay free of an HTTP/TLS
//! stack.

use std::ffi::OsStr;
use std::path::Path;
use std::process::{Output, Stdio};
use std::time::Duration;

use cadencr_provider_sdk::{ProviderError, UpdateReport};
use serde::Deserialize;

use crate::cli;

const INSTALLER_URL: &str = "https://antigravity.google/cli/install.sh";
const BASE_URL_VARIABLE: &str = "DOWNLOAD_BASE_URL=";
// The host allows 20 seconds for the whole `updates` command, which makes two
// sequential requests.
const FETCH_SECONDS: &str = "8";
const FETCH_TIMEOUT: Duration = Duration::from_secs(9);
const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
// `agy update` downloads a ~270 MB build; the host stops it after 10 minutes.
const UPDATE_TIMEOUT: Duration = Duration::from_secs(570);
// The host shows the last 600 characters of a message: keep the prefix.
const UPDATE_OUTPUT_TAIL: usize = 500;
/// musl's C library or dynamic loader. The installer asks `ldd` instead;
/// every musl system ships one of these files.
const MUSL_FILES: [&str; 4] = [
    "/lib/libc.musl-x86_64.so.1",
    "/lib/libc.musl-aarch64.so.1",
    "/lib/ld-musl-x86_64.so.1",
    "/lib/ld-musl-aarch64.so.1",
];

pub async fn report() -> Result<UpdateReport, ProviderError> {
    // Without a CLI the host shows "Not installed" and no release, so there is
    // nothing to look up.
    let Some(binary) = cli::find()? else {
        return Ok(UpdateReport::default());
    };
    let (current, published) = tokio::try_join!(installed_version(&binary), latest_version())?;
    let latest = newest(&current, published);
    Ok(UpdateReport::builder()
        .current_version(current)
        .latest_version(latest.clone())
        .available_versions(vec![latest])
        .supports_target_version(false)
        .build())
}

pub async fn update(target: Option<&str>) -> Result<Option<String>, ProviderError> {
    if let Some(target) = target {
        return Err(ProviderError::new(format!(
            "`agy update` installs only the latest Antigravity CLI; version `{target}` cannot be targeted"
        )));
    }
    let binary = cli::resolve()?;
    let output = run(&binary, &["update"], UPDATE_TIMEOUT).await?;
    if output.status.success() {
        return Ok(None);
    }
    // The user's own CLI reporting on its own install: the cause (permissions,
    // disk space, network) is only in its output.
    Err(ProviderError::new(format!(
        "`agy update` failed ({}): {}",
        output.status,
        output_tail(&output, UPDATE_OUTPUT_TAIL)
    )))
}

pub(crate) async fn installed_version(binary: &Path) -> Result<String, ProviderError> {
    let output = run(binary, &["--version"], VERSION_TIMEOUT).await?;
    if !output.status.success() {
        return Err(ProviderError::new(format!(
            "could not read the installed Antigravity CLI version: {}",
            output_tail(&output, 300)
        )));
    }
    cli::version_from_output(&String::from_utf8_lossy(&output.stdout))
        .ok_or_else(|| ProviderError::new("`agy --version` did not print a recognizable version"))
}

async fn latest_version() -> Result<String, ProviderError> {
    let platform = manifest_platform().ok_or_else(|| {
        ProviderError::new(format!(
            "the Antigravity CLI publishes no release for {}-{}",
            std::env::consts::OS,
            std::env::consts::ARCH
        ))
    })?;
    let curl = cli_discovery::find_on_path("curl").ok_or_else(|| {
        ProviderError::new("`curl` is required to look up Antigravity CLI releases")
    })?;
    let installer = fetch(&curl, INSTALLER_URL, "the Antigravity CLI installer").await?;
    let base_url = base_url_from_installer(&installer).ok_or_else(|| {
        ProviderError::new("the Antigravity CLI installer no longer names its release server")
    })?;
    let manifest_url = format!("{base_url}/manifests/{platform}.json");
    let manifest = fetch(&curl, &manifest_url, "the Antigravity CLI release manifest").await?;
    version_from_manifest(&manifest).map_err(|reason| {
        ProviderError::new(format!(
            "the Antigravity CLI release manifest is unusable: {reason}"
        ))
    })
}

async fn fetch(curl: &Path, url: &str, label: &str) -> Result<String, ProviderError> {
    let args = [
        "-fsSL",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-filesize",
        "1048576",
        "--max-time",
        FETCH_SECONDS,
        "--",
        url,
    ];
    let output = run(curl, &args, FETCH_TIMEOUT)
        .await
        .map_err(|error| ProviderError::new(format!("could not reach {label}: {error}")))?;
    if !output.status.success() {
        return Err(ProviderError::new(format!(
            "could not reach {label} ({}): {}",
            output.status,
            output_tail(&output, 300)
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Run a short-lived command noninteractively (stdin closed) and capture its
/// output, killing it when `timeout` elapses. The host starts the connector in
/// the user's home directory, which the command inherits.
pub(crate) async fn run(
    program: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<Output, ProviderError> {
    let label = command_label(program, args);
    let mut command = cli::command(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    match tokio::time::timeout(timeout, command.output()).await {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(error)) => Err(ProviderError::new(format!(
            "could not run `{label}`: {error}"
        ))),
        Err(_) => Err(ProviderError::new(format!(
            "`{label}` timed out after {} seconds",
            timeout.as_secs()
        ))),
    }
}

fn command_label(program: &Path, args: &[&str]) -> String {
    let name = program
        .file_name()
        .unwrap_or_else(|| OsStr::new("command"))
        .to_string_lossy();
    std::iter::once(name.as_ref())
        .chain(args.iter().copied())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Last `max` characters of combined command output for an error message.
fn output_tail(output: &Output, max: usize) -> String {
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout).trim(),
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let trimmed = combined.trim();
    let count = trimmed.chars().count();
    if count <= max {
        return trimmed.to_string();
    }
    let tail: String = trimmed.chars().skip(count - max).collect();
    format!("…{tail}")
}

fn base_url_from_installer(script: &str) -> Option<String> {
    script
        .lines()
        .find_map(|line| line.trim().strip_prefix(BASE_URL_VARIABLE))
        .map(|value| value.trim().trim_matches(|ch| ch == '"' || ch == '\''))
        .filter(|url| url.starts_with("https://") && !url.contains(char::is_whitespace))
        .map(|url| url.trim_end_matches('/').to_owned())
}

fn version_from_manifest(manifest: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Manifest {
        version: String,
    }
    let manifest: Manifest = serde_json::from_str(manifest).map_err(|error| error.to_string())?;
    cli::parse_version(&manifest.version)
        .ok_or_else(|| format!("`{}` is not a version", manifest.version))
}

/// Releases roll out gradually, so the manifest can trail a CLI that already
/// updated itself. Never offer that older build as an update.
fn newest(current: &str, published: String) -> String {
    match (
        semver::Version::parse(current),
        semver::Version::parse(&published),
    ) {
        (Ok(installed), Ok(release)) if installed > release => current.to_owned(),
        _ => published,
    }
}

fn manifest_platform() -> Option<String> {
    let os = std::env::consts::OS;
    let musl = os == "linux" && MUSL_FILES.iter().any(|path| Path::new(path).exists());
    platform_name(os, std::env::consts::ARCH, musl)
}

/// The installer's platform names: `darwin_arm64`, `linux_amd64_musl`, …
fn platform_name(os: &str, arch: &str, musl: bool) -> Option<String> {
    let os = match os {
        "macos" => "darwin",
        "linux" => "linux",
        _ => return None,
    };
    let arch = match arch {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        _ => return None,
    };
    let suffix = if musl && os == "linux" { "_musl" } else { "" };
    Some(format!("{os}_{arch}{suffix}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_release_server_from_the_installer() {
        let script = "set -euo pipefail\n\n# 1. Default Setup\nDOWNLOAD_BASE_URL=\"https://agy-updater.example.run.app/\"\nTARGET_DIR=\"$HOME/.local/bin\"\n";
        assert_eq!(
            base_url_from_installer(script).as_deref(),
            Some("https://agy-updater.example.run.app")
        );
        assert_eq!(
            base_url_from_installer("DOWNLOAD_BASE_URL='https://single.example'").as_deref(),
            Some("https://single.example")
        );
        assert_eq!(
            base_url_from_installer("DOWNLOAD_BASE_URL=http://insecure.example"),
            None
        );
        assert_eq!(base_url_from_installer("echo hello"), None);
    }

    #[test]
    fn reads_the_manifest_version() {
        let manifest = r#"{"version": "1.5.28", "url": "https://storage.googleapis.com/x.tar.gz", "sha512": "ab"}"#;
        assert_eq!(version_from_manifest(manifest).as_deref(), Ok("1.5.28"));
        assert_eq!(
            version_from_manifest(r#"{"version": "v1.6.0"}"#).as_deref(),
            Ok("1.6.0")
        );
        assert_eq!(
            version_from_manifest(r#"{"version": "latest"}"#),
            Err("`latest` is not a version".to_owned())
        );
        let error = version_from_manifest("<html>404</html>").unwrap_err();
        assert!(error.contains("expected value"), "{error}");
    }

    #[test]
    fn never_offers_an_older_release() {
        assert_eq!(newest("1.5.27", "1.5.28".into()), "1.5.28");
        assert_eq!(newest("1.5.28", "1.5.28".into()), "1.5.28");
        assert_eq!(newest("1.5.30", "1.5.28".into()), "1.5.30");
        assert_eq!(newest("1.6.0-beta.1", "1.5.28".into()), "1.6.0-beta.1");
    }

    #[test]
    fn names_platforms_like_the_installer() {
        assert_eq!(
            platform_name("macos", "aarch64", false).as_deref(),
            Some("darwin_arm64")
        );
        assert_eq!(
            platform_name("macos", "x86_64", true).as_deref(),
            Some("darwin_amd64")
        );
        assert_eq!(
            platform_name("linux", "x86_64", false).as_deref(),
            Some("linux_amd64")
        );
        assert_eq!(
            platform_name("linux", "aarch64", true).as_deref(),
            Some("linux_arm64_musl")
        );
        assert_eq!(platform_name("windows", "x86_64", false), None);
        assert_eq!(platform_name("linux", "riscv64", false), None);
    }

    #[cfg(unix)]
    #[test]
    fn captures_output_and_times_out() {
        let runtime = cli::runtime().unwrap();
        let output = runtime
            .block_on(run(
                Path::new("/bin/sh"),
                &["-c", "echo out; echo err >&2"],
                Duration::from_secs(5),
            ))
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output_tail(&output, 100), "out\nerr");
        assert_eq!(output_tail(&output, 3), "…err");

        let error = runtime
            .block_on(run(
                Path::new("/bin/sh"),
                &["-c", "sleep 5"],
                Duration::from_millis(100),
            ))
            .unwrap_err();
        assert!(error.to_string().contains("`sh -c sleep 5` timed out"));
    }
}
