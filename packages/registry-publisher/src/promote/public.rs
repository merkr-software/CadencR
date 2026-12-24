use std::path::Path;

use cadencr_registry_core::{ListingMedia, MediaImage};

use crate::binding::ExpectedArtifact;
use crate::mirror::artifacts::{combine_cleanup, OwnedDirectory};
use crate::{DownloadRequest, Downloader, PublisherError};

/// Download every public asset and check its exact size and digest.
pub(crate) fn verify(
    expected: &[ExpectedArtifact],
    directory: &Path,
    downloader: &impl Downloader,
) -> Result<(), PublisherError> {
    verify_with_policy(expected, directory, downloader, None, None)
}

/// [`verify`] for the publication of one catalog entry of `kind`: its web
/// archives are verified as such, and its listing media (every image of
/// which must be one of its assets) as images, never as archives.
#[bon::builder]
pub(crate) fn verify_package(
    expected: &[ExpectedArtifact],
    directory: &Path,
    downloader: &impl Downloader,
    kind: &str,
    media: Option<&ListingMedia>,
) -> Result<(), PublisherError> {
    for (slot, image) in media.into_iter().flat_map(crate::media::images) {
        if !expected.iter().any(|artifact| is_image(artifact, image)) {
            return Err(PublisherError::new(format!(
                "listing media {} is not an asset of its publication",
                slot.name()
            )));
        }
    }
    verify_with_policy(expected, directory, downloader, Some(kind), media)
}

fn is_image(artifact: &ExpectedArtifact, image: &MediaImage) -> bool {
    artifact.expected_url == image.url
        && artifact.sha256 == image.sha256
        && artifact.size == image.size
}

fn verify_with_policy(
    expected: &[ExpectedArtifact],
    directory: &Path,
    downloader: &impl Downloader,
    kind: Option<&str>,
    media: Option<&ListingMedia>,
) -> Result<(), PublisherError> {
    for artifact in expected {
        let image = media
            .into_iter()
            .flat_map(crate::media::images)
            .map(|(_, image)| image)
            .find(|image| is_image(artifact, image));
        let temporary = OwnedDirectory::create(directory, ".promote-public-")?;
        let output = temporary.path().join("asset");
        let result = downloader.download(DownloadRequest {
            url: &artifact.expected_url,
            sha256: &artifact.sha256,
            output: output.clone(),
            max_bytes: artifact.size,
        });
        let result = result.and_then(|downloaded| {
            if downloaded.size != artifact.size || downloaded.sha256 != artifact.sha256 {
                return Err(PublisherError::new("public asset size does not match"));
            }
            if let Some(image) = image {
                return crate::media::verify_media_file(image, &output);
            }
            match web_archive_kind(kind, &artifact.name) {
                Some("theme") => cadencr_registry_core::verify_theme_archive(&output)?,
                Some("tab") => cadencr_registry_core::verify_tab_archive(&output)?,
                _ => {}
            }
            Ok(())
        });
        combine_cleanup(result, temporary.remove())?;
    }
    Ok(())
}

/// The kind of the web archive an asset holds: `theme.tar.gz` or
/// `tab.tar.gz` for a standalone package, a plugin member's web archive (see
/// [`cadencr_registry_core::plugin_web_archive_kind`]) for a plugin.
fn web_archive_kind(kind: Option<&str>, name: &str) -> Option<&'static str> {
    match kind {
        Some("plugin") => cadencr_registry_core::plugin_web_archive_kind(name),
        _ => {
            let archive = kind.map(cadencr_registry_core::descriptor_key);
            ["theme", "tab"]
                .into_iter()
                .find(|web| archive == Some(*web) && name == format!("{web}.tar.gz"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::binding::ArtifactSource;
    use crate::Downloaded;
    use sha2::{Digest as _, Sha256};

    /// Serves `bytes` for every URL and vouches for whatever was asked.
    struct Vouching(Vec<u8>);
    impl Downloader for Vouching {
        fn download(&self, request: DownloadRequest<'_>) -> Result<Downloaded, PublisherError> {
            std::fs::write(&request.output, &self.0).unwrap();
            Ok(Downloaded {
                sha256: request.sha256.into(),
                size: request.max_bytes,
            })
        }
    }

    #[test]
    fn listing_media_is_read_back_as_images_of_the_publication() {
        let bytes = crate::media::tests::png(64, 64);
        let release = "https://github.com/cadencr/registry/releases/download/theme-ember-v1.0.0";
        let image = MediaImage {
            url: format!("{release}/media-icon.png"),
            sha256: crate::hex(&Sha256::digest(&bytes)),
            size: bytes.len() as u64,
            media_type: cadencr_registry_core::MediaType::Png,
            width: 64,
            height: 64,
            caption: None,
        };
        let media = ListingMedia {
            target: cadencr_registry_core::MediaTarget {
                kind: "theme".into(),
                id: "ember".into(),
                version: "1.0.0".into(),
            },
            icon: Some(image.clone()),
            gallery: Vec::new(),
        };
        let expected = vec![ExpectedArtifact {
            name: "media-icon.png".into(),
            sha256: image.sha256.clone(),
            size: image.size,
            source: ArtifactSource::Bytes(Vec::new()),
            expected_url: image.url.clone(),
        }];
        let root = tempfile::tempdir().unwrap();
        let run = |expected: &[ExpectedArtifact], served: Vec<u8>| {
            verify_package()
                .expected(expected)
                .directory(root.path())
                .downloader(&Vouching(served))
                .kind("theme")
                .media(&media)
                .call()
        };
        run(&expected, bytes.clone()).unwrap();
        let mut stretched = bytes.clone();
        stretched[19] = 65;
        assert!(
            run(&expected, stretched).is_err(),
            "public bytes are re-verified"
        );
        let error = run(&[], bytes).unwrap_err();
        assert!(error.to_string().contains("not an asset"), "{error}");
    }

    #[test]
    fn web_archives_are_recognized_per_package_kind() {
        assert_eq!(
            web_archive_kind(Some("theme"), "theme.tar.gz"),
            Some("theme")
        );
        assert_eq!(web_archive_kind(Some("tab"), "tab.tar.gz"), Some("tab"));
        assert_eq!(web_archive_kind(Some("tab"), "theme.tar.gz"), None);
        assert_eq!(web_archive_kind(Some("page"), "tab.tar.gz"), Some("tab"));
        assert_eq!(
            web_archive_kind(Some("plugin"), "page-issues-tab.tar.gz"),
            Some("tab")
        );
        assert_eq!(web_archive_kind(None, "theme.tar.gz"), None);
        let plugin = Some("plugin");
        assert_eq!(
            web_archive_kind(plugin, "theme-aurora-theme-theme.tar.gz"),
            Some("theme")
        );
        assert_eq!(
            web_archive_kind(plugin, "tab-aurora-tab-tab.tar.gz"),
            Some("tab")
        );
        assert_eq!(
            web_archive_kind(plugin, "tab-aurora-tab-backend-linux-x86_64-ab.tar.gz"),
            None
        );
        assert_eq!(
            web_archive_kind(plugin, "provider-agent-darwin-aarch64-ab.tar.gz"),
            None
        );
        assert_eq!(web_archive_kind(plugin, "theme--theme.tar.gz"), None);
    }
}
