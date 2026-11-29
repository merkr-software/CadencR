//! `cadencr registry inspect-media`: the listing-media image object an
//! author pastes into a schema-2 submission's `media`.
use std::path::Path;

use cadencr_registry_core::{MediaImage, MAX_GALLERY_IMAGE_BYTES};
use sha2::{Digest as _, Sha256};

use crate::{operation_error, output, Diagnostic};

const CODE: &str = "MEDIA_INSPECTION_FAILED";

/// Print `{url, sha256, size, media_type, width, height[, caption]}` for a
/// local PNG, JPEG or WebP file: one complete still image, its structure
/// checked like the app checks it. Placement, limits and the URL's release
/// are checked by `validate-submission`.
pub(crate) fn inspect(
    file: &Path,
    url: &str,
    caption: Option<&str>,
) -> Result<Option<String>, Diagnostic> {
    let failed = |error: &dyn std::fmt::Display| {
        operation_error(CODE, format!("{}: {error}", file.display()))
    };
    // A regular file (never through a link) of at most the gallery limit.
    let bytes = cadencr_plugin_core::read_regular_bounded(file, MAX_GALLERY_IMAGE_BYTES)
        .map_err(|error| failed(&error))?;
    let info =
        cadencr_registry_core::inspect_media_bytes(&bytes).map_err(|error| failed(&error))?;
    let image = MediaImage {
        url: url.into(),
        sha256: crate::app::hex(&Sha256::digest(&bytes)),
        size: bytes.len() as u64,
        media_type: info.media_type,
        width: info.width,
        height: info.height,
        caption: caption.map(str::to_owned),
    };
    let value = serde_json::to_value(image).map_err(|error| operation_error(CODE, error))?;
    output::write_receipt(&value, CODE)
}

#[cfg(test)]
mod tests {
    use crate::args::Cli;
    use clap::Parser as _;

    #[test]
    fn parses_inspect_media_and_prints_its_own_json() {
        let cli = Cli::try_parse_from([
            "cadencr",
            "--json",
            "registry",
            "inspect-media",
            "--file",
            "icon.png",
            "--url",
            "https://github.com/acme/themes/releases/download/v1/icon.png",
        ])
        .unwrap();
        assert!(cli.writes_index_to_stdout());
        assert!(
            Cli::try_parse_from(["cadencr", "registry", "inspect-media", "--file", "a.png"])
                .is_err()
        );
        assert!(Cli::try_parse_from([
            "cadencr",
            "registry",
            "inspect-media",
            "--file",
            "a.png",
            "--url",
            "u",
            "--caption",
            "Overview"
        ])
        .is_ok());
    }

    #[test]
    fn refuses_what_is_not_a_bounded_image_file() {
        let root = tempfile::tempdir().unwrap();
        let svg = root.path().join("icon.svg");
        std::fs::write(&svg, "<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        let error = super::inspect(&svg, "u", None).unwrap_err();
        assert_eq!(error.code, super::CODE);
        assert!(
            error.message.contains("PNG, JPEG or WebP"),
            "{}",
            error.message
        );
        assert!(super::inspect(root.path(), "u", None).is_err());
        let large = root.path().join("large.png");
        std::fs::write(&large, vec![0; super::MAX_GALLERY_IMAGE_BYTES as usize + 1]).unwrap();
        let error = super::inspect(&large, "u", None).unwrap_err();
        assert!(error.message.contains("file limit"), "{}", error.message);
        #[cfg(unix)]
        {
            let image = root.path().join("image.png");
            std::fs::write(
                &image,
                cadencr_plugin_core::raster::test_support::png(64, 64),
            )
            .unwrap();
            let link = root.path().join("link.png");
            std::os::unix::fs::symlink(&image, &link).unwrap();
            assert!(
                super::inspect(&link, "u", None).is_err(),
                "never through a link"
            );
        }
    }
}
