//! `cadencr update`.
//!
//! The desktop app updates itself (electron-updater), so for an app
//! installation the CLI only asks it to check now; its update banner then
//! downloads the update and offers to restart. A server installation has no
//! app: the CLI downloads the latest server archive from GitHub Releases and
//! replaces the installation itself (`server_archive`). `--check` compares the
//! installed version against the latest release carrying packages for this
//! installation (stable `/releases/latest` on macOS, or the newest `vX.Y.Z` /
//! `vX.Y.Z-linux-alpha` release with matching Linux assets).

use std::path::Path;
use std::time::Duration;

use super::connection::Connection;
use super::install::Installation;
use super::resources::bundled_app_version;
use super::{block_on, launch, usage};
use crate::{operation_error, Diagnostic};

mod releases;
mod server_archive;

use releases::{
    select_linux_desktop_release, select_server_release, server_archive_urls, Release,
    LATEST_RELEASE_URL, RELEASES_LIST_URL,
};
use server_archive::ServerUpdate;

pub(super) fn run(check: bool, archive: Option<&Path>) -> Result<Option<String>, Diagnostic> {
    if check {
        let installation = Installation::detect()?;
        let current = installed_version(&installation)?;
        return block_on(check_latest(&installation, &current))?;
    }
    if let Some(update) = ServerUpdate::detect()? {
        return run_server(update, archive);
    }
    match Installation::detect()? {
        Installation::Server { root, .. } => run_server(ServerUpdate::begin(&root)?, archive),
        Installation::App { .. } | Installation::AppImage { .. } => {
            Connection::refuse_running("Stop `cadencr serve`, update, then start it again.")?;
            if archive.is_some() {
                return Err(usage("--archive only applies to a server installation"));
            }
            launch::update()?;
            Ok(Some(
                "CadencR is checking for updates; follow the download and restart in its window."
                    .to_string(),
            ))
        }
    }
}

fn run_server(update: ServerUpdate, archive: Option<&Path>) -> Result<Option<String>, Diagnostic> {
    Connection::refuse_running("Stop `cadencr serve`, update, then start it again.")?;
    let current = update.prepare()?;
    match archive {
        Some(archive) => {
            let installed = update.install_local(archive)?;
            Ok(Some(format!(
                "Replaced CadencR {current} with {installed}. Start it again with `cadencr serve`."
            )))
        }
        None => block_on(update_server(&update, &current))?,
    }
}

fn installed_version(installation: &Installation) -> Result<String, Diagnostic> {
    match installation {
        Installation::Server { version, .. } => Ok(version.clone()),
        Installation::App { .. } | Installation::AppImage { .. } => bundled_app_version()
            .ok_or_else(|| {
                operation_error(
                    "CLI_UPDATE_UNAVAILABLE",
                    "this cadencr command was not built with a CadencR release",
                )
            }),
    }
}

async fn check_latest(
    installation: &Installation,
    current: &str,
) -> Result<Option<String>, Diagnostic> {
    let client = client()?;
    let latest = match installation {
        Installation::Server { .. } => latest_server_release(&client).await?.1,
        Installation::App { .. } | Installation::AppImage { .. } if cfg!(target_os = "linux") => {
            match latest_linux_desktop_version(&client).await? {
                Some(version) => version,
                None => return Ok(Some(format!("CadencR {current} is up to date."))),
            }
        }
        Installation::App { .. } | Installation::AppImage { .. } => {
            latest_release(&client).await?.1
        }
    };
    Ok(Some(if is_newer(&latest, current)? {
        format!(
            "CadencR {latest} is available (installed: {current}). Run `cadencr update` to install it."
        )
    } else {
        format!("CadencR {current} is up to date.")
    }))
}

async fn update_server(update: &ServerUpdate, current: &str) -> Result<Option<String>, Diagnostic> {
    let client = client()?;
    let (release, latest) = latest_server_release(&client).await?;
    if !is_newer(&latest, current)? {
        return Ok(Some(format!("CadencR {current} is up to date.")));
    }
    let platform = server_archive::host_platform()?;
    let name = server_archive::asset_name_for(&latest, platform);
    let (archive, checksum) = server_archive_urls(&release, &latest, platform)?;
    let expected = parse_checksum(&fetch_text(&client, &checksum).await?, &name)?;
    update
        .install_remote(&client, &archive, &expected, &latest)
        .await?;
    Ok(Some(format!(
        "Updated CadencR from {current} to {latest}. Start it again with `cadencr serve`."
    )))
}

fn client() -> Result<reqwest::Client, Diagnostic> {
    reqwest::Client::builder()
        .user_agent(concat!("cadencr-cli/", env!("CADENCR_CLI_VERSION")))
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| operation_error("CLI_UPDATE_FAILED", error))
}

/// The latest release and its version.
async fn latest_release(client: &reqwest::Client) -> Result<(Release, String), Diagnostic> {
    let release: Release = fetch_json(client, LATEST_RELEASE_URL).await?;
    let latest = release.tag_name.trim_start_matches('v').to_string();
    Ok((release, latest))
}

/// The latest non-draft release carrying a server archive for this machine.
/// Scans recent releases in one call (covering both `vX.Y.Z` and
/// `vX.Y.Z-linux-alpha` prereleases under GitHub Immutable Releases), falling
/// back to `/releases/latest` only if page 1 contains no matching archive.
async fn latest_server_release(client: &reqwest::Client) -> Result<(Release, String), Diagnostic> {
    let platform = server_archive::host_platform()?;
    let releases: Vec<Release> = fetch_json(client, RELEASES_LIST_URL).await?;
    if let Some(found) = select_server_release(releases, platform) {
        return Ok(found);
    }
    let (latest, version) = latest_release(client).await?;
    if server_archive_urls(&latest, &version, platform).is_ok() {
        return Ok((latest, version));
    }
    Err(operation_error(
        "CLI_UPDATE_UNAVAILABLE",
        format!("no published release carries a server archive for {platform}"),
    ))
}

async fn latest_linux_desktop_version(
    client: &reqwest::Client,
) -> Result<Option<String>, Diagnostic> {
    let releases: Vec<Release> = fetch_json(client, RELEASES_LIST_URL).await?;
    Ok(select_linux_desktop_release(releases).map(|(_, version)| version))
}

fn is_newer(candidate: &str, current: &str) -> Result<bool, Diagnostic> {
    Ok(
        parse_version(candidate)?.cmp_precedence(&parse_version(current)?)
            == std::cmp::Ordering::Greater,
    )
}

fn parse_version(text: &str) -> Result<semver::Version, Diagnostic> {
    semver::Version::parse(text)
        .map_err(|error| operation_error("CLI_UPDATE_FAILED", format!("version {text:?}: {error}")))
}

/// A `sha256sum` line for exactly this asset.
fn parse_checksum(text: &str, name: &str) -> Result<String, Diagnostic> {
    text.lines()
        .filter_map(|line| line.split_once("  "))
        .find(|(_, file)| file.trim() == name)
        .map(|(digest, _)| digest.to_ascii_lowercase())
        .filter(|digest| digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| {
            operation_error(
                "CLI_UPDATE_FAILED",
                format!("the checksum file has no valid SHA-256 for {name}"),
            )
        })
}

async fn fetch_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, Diagnostic> {
    serde_json::from_str(&fetch_text(client, url).await?)
        .map_err(|error| operation_error("CLI_UPDATE_FAILED", format!("{url}: {error}")))
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<String, Diagnostic> {
    let failed =
        |error: reqwest::Error| operation_error("CLI_UPDATE_FAILED", format!("{url}: {error}"));
    client
        .get(url)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?
        .text()
        .await
        .map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_releases_and_prereleases() {
        assert!(is_newer("0.17.0", "0.16.9").unwrap());
        assert!(is_newer("0.16.10", "0.16.9").unwrap());
        assert!(!is_newer("0.16.1", "0.16.1").unwrap());
        assert!(!is_newer("0.16.0", "0.16.1").unwrap());
        assert!(is_newer("0.17.0", "0.17.0-beta.1").unwrap());
        assert!(is_newer("0.17.0-beta.10", "0.17.0-beta.9").unwrap());
        assert!(!is_newer("0.17.0+build", "0.17.0").unwrap());
        assert!(is_newer("v1.0.0", "0.1.0").is_err());
        assert!(is_newer("1.0", "0.1.0").is_err());
    }

    #[test]
    fn checksums_match_the_exact_asset() {
        let digest = "a".repeat(64);
        let text = format!("{digest}  cadencr-server-1.0.0-linux-x64.tar.gz\n");
        assert_eq!(
            parse_checksum(&text, "cadencr-server-1.0.0-linux-x64.tar.gz").unwrap(),
            digest
        );
        assert!(parse_checksum(&text, "other.tar.gz").is_err());
        assert!(parse_checksum("xyz  cadencr.tar.gz\n", "cadencr.tar.gz").is_err());
    }
}
