//! GitHub release selection for `cadencr update`.
//!
//! Under GitHub Immutable Releases, Linux alpha builds and server archives
//! ship on dedicated `vX.Y.Z-linux-alpha` prereleases while `/releases/latest`
//! stays on the stable macOS `vX.Y.Z` release.

use serde::Deserialize;

use super::server_archive;
use crate::{operation_error, Diagnostic};

pub(super) const LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/merkr-software/cadencr/releases/latest";
pub(super) const RELEASES_LIST_URL: &str =
    "https://api.github.com/repos/merkr-software/cadencr/releases?per_page=100";
const LINUX_ALPHA_TAG_SUFFIX: &str = "-linux-alpha";

#[derive(Deserialize)]
pub(super) struct Release {
    pub(super) tag_name: String,
    #[serde(default)]
    pub(super) draft: bool,
    pub(super) assets: Vec<Asset>,
}

#[derive(Deserialize)]
pub(super) struct Asset {
    pub(super) name: String,
    pub(super) browser_download_url: String,
}

pub(super) fn release_app_version(tag: &str) -> Option<(semver::Version, bool)> {
    let stripped = tag.strip_prefix('v')?;
    let (version, is_alpha) = match stripped.strip_suffix(LINUX_ALPHA_TAG_SUFFIX) {
        Some(base) => (base, true),
        None => (stripped, false),
    };
    let parsed = semver::Version::parse(version).ok()?;
    if !parsed.pre.is_empty() || !parsed.build.is_empty() {
        return None;
    }
    Some((parsed, is_alpha))
}

fn select_matching_release<F>(releases: Vec<Release>, matches: F) -> Option<(Release, String)>
where
    F: Fn(&Release, &str) -> bool,
{
    let mut best: Option<(semver::Version, bool, Release)> = None;
    for release in releases {
        if release.draft {
            continue;
        }
        let Some((parsed, is_alpha)) = release_app_version(&release.tag_name) else {
            continue;
        };
        let beats_best = best.as_ref().is_none_or(|(best_ver, best_is_alpha, _)| {
            (&parsed, !is_alpha) > (best_ver, !*best_is_alpha)
        });
        if !beats_best {
            continue;
        }
        let version = parsed.to_string();
        if matches(&release, &version) {
            best = Some((parsed, is_alpha, release));
        }
    }
    best.map(|(parsed, _, release)| (release, parsed.to_string()))
}

pub(super) fn select_server_release(
    releases: Vec<Release>,
    platform: &str,
) -> Option<(Release, String)> {
    select_matching_release(releases, |release, version| {
        server_archive_urls(release, version, platform).is_ok()
    })
}

pub(super) fn select_linux_desktop_release(releases: Vec<Release>) -> Option<(Release, String)> {
    select_matching_release(releases, |release, _| {
        release
            .assets
            .iter()
            .any(|asset| asset.name == "linux-alpha-linux.yml" || asset.name == "latest-linux.yml")
    })
}

pub(super) fn server_archive_urls(
    release: &Release,
    version: &str,
    platform: &str,
) -> Result<(String, String), Diagnostic> {
    let name = server_archive::asset_name_for(version, platform);
    Ok((
        asset_url(release, &name)?,
        asset_url(release, &format!("{name}.sha256"))?,
    ))
}

pub(super) fn asset_url(release: &Release, name: &str) -> Result<String, Diagnostic> {
    release
        .assets
        .iter()
        .find(|asset| asset.name == name)
        .map(|asset| asset.browser_download_url.clone())
        .ok_or_else(|| {
            operation_error(
                "CLI_UPDATE_UNAVAILABLE",
                format!("release {} has no {name}", release.tag_name),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: impl Into<String>) -> Asset {
        let name = name.into();
        Asset {
            browser_download_url: format!("https://example.invalid/{name}"),
            name,
        }
    }

    fn release_with(tag: &str, draft: bool, assets: Vec<Asset>) -> Release {
        Release {
            tag_name: tag.into(),
            draft,
            assets,
        }
    }

    fn server_assets(version: &str, platform: &str) -> Vec<Asset> {
        let name = server_archive::asset_name_for(version, platform);
        vec![asset(name.clone()), asset(format!("{name}.sha256"))]
    }

    #[test]
    fn a_missing_asset_is_reported() {
        let release = release_with("v1.0.0", false, vec![asset("a")]);
        assert_eq!(
            asset_url(&release, "a").unwrap(),
            "https://example.invalid/a"
        );
        assert_eq!(
            asset_url(&release, "b").unwrap_err().code,
            "CLI_UPDATE_UNAVAILABLE"
        );
    }

    #[test]
    fn selects_newest_published_server_archive_and_skips_incomplete_or_unrelated_releases() {
        let releases = vec![
            release_with("v0.19.0", false, vec![]),
            release_with(
                "v0.19.0-linux-alpha",
                true,
                server_assets("0.19.0", "linux-x64"),
            ),
            release_with("v0.19.0-rc.1", false, server_assets("0.19.0", "linux-x64")),
            release_with(
                "v0.19.0-beta.1-linux-alpha",
                false,
                server_assets("0.19.0", "linux-x64"),
            ),
            release_with("v0.19.0+build", false, server_assets("0.19.0", "linux-x64")),
            release_with("cli/v0.20.0", false, server_assets("0.20.0", "linux-x64")),
            release_with(
                "v0.18.2-linux-alpha",
                false,
                vec![asset("cadencr-server-0.18.2-linux-x64.tar.gz")],
            ),
            release_with(
                "v0.18.1-linux-alpha",
                false,
                server_assets("0.18.1", "linux-arm64"),
            ),
            release_with(
                "v0.17.0-linux-alpha",
                false,
                server_assets("0.17.0", "linux-x64"),
            ),
            release_with(
                "v0.18.0-linux-alpha",
                false,
                server_assets("0.18.0", "linux-x64"),
            ),
        ];
        let (picked, version) = select_server_release(releases, "linux-x64").unwrap();
        assert_eq!(picked.tag_name, "v0.18.0-linux-alpha");
        assert_eq!(version, "0.18.0");
        assert!(
            select_server_release(vec![release_with("v0.19.0", false, vec![])], "linux-x64")
                .is_none()
        );
    }

    #[test]
    fn prefers_stable_release_over_linux_alpha_for_same_version_in_either_order() {
        for pair in [
            vec![
                release_with(
                    "v1.0.0-linux-alpha",
                    false,
                    server_assets("1.0.0", "linux-x64"),
                ),
                release_with("v1.0.0", false, server_assets("1.0.0", "linux-x64")),
            ],
            vec![
                release_with("v1.0.0", false, server_assets("1.0.0", "linux-x64")),
                release_with(
                    "v1.0.0-linux-alpha",
                    false,
                    server_assets("1.0.0", "linux-x64"),
                ),
            ],
        ] {
            let (picked, version) = select_server_release(pair, "linux-x64").unwrap();
            assert_eq!(picked.tag_name, "v1.0.0");
            assert_eq!(version, "1.0.0");
        }
    }

    #[test]
    fn selects_newest_linux_desktop_release_for_check() {
        let releases = vec![
            release_with("v0.18.0", false, vec![asset("latest-mac.yml")]),
            release_with(
                "v0.17.0-linux-alpha",
                false,
                vec![asset("linux-alpha-linux.yml")],
            ),
            release_with(
                "v0.16.0-linux-alpha",
                false,
                vec![asset("latest-linux.yml")],
            ),
        ];
        let (picked, version) = select_linux_desktop_release(releases).unwrap();
        assert_eq!(picked.tag_name, "v0.17.0-linux-alpha");
        assert_eq!(version, "0.17.0");
    }
}
