//! What an image file is: its format and dimensions, from a walk of the
//! whole file's structure by the raster validator themes share (complete,
//! still, of frame types Chromium decodes). Nothing is decoded; the signed
//! digest already binds the exact bytes.
use super::{MediaImage, MediaType, MAX_DIMENSION};
use crate::RegistryError;
use cadencr_plugin_core::raster::{raster_dimensions, RasterError, RasterFormat, RasterLimits};

/// Listing media may be up to 8192 pixels per side, with no other pixel cap.
const LIMITS: RasterLimits = RasterLimits {
    max_side: MAX_DIMENSION,
    max_pixels: MAX_DIMENSION as u64 * MAX_DIMENSION as u64,
};

/// The format and pixel dimensions of an image file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MediaInfo {
    pub media_type: MediaType,
    pub width: u32,
    pub height: u32,
}

/// Read `bytes`' format and dimensions: one complete still PNG, JPEG or WebP.
pub fn inspect_media_bytes(bytes: &[u8]) -> Result<MediaInfo, RegistryError> {
    let format = RasterFormat::sniff(bytes)
        .ok_or_else(|| RegistryError::single("media must be a PNG, JPEG or WebP image"))?;
    let (width, height) =
        raster_dimensions(format, bytes, LIMITS).map_err(|error| match error {
            RasterError::Malformed(problem) => RegistryError::single(format!(
                "media must be one complete still PNG, JPEG or WebP image: {problem}"
            )),
            RasterError::OutOfBounds => {
                RegistryError::single("media dimensions must be between 1 and 8192 pixels per side")
            }
        })?;
    let media_type = match format {
        RasterFormat::Png => MediaType::Png,
        RasterFormat::Jpeg => MediaType::Jpeg,
        RasterFormat::Webp => MediaType::Webp,
    };
    Ok(MediaInfo {
        media_type,
        width,
        height,
    })
}

/// Check downloaded or staged bytes against their signed image: exact size
/// and SHA-256 first, then one complete still image of the signed format
/// and dimensions.
pub fn verify_media_bytes(bytes: &[u8], image: &MediaImage) -> Result<(), RegistryError> {
    if bytes.len() as u64 != image.size {
        return Err(RegistryError::single(
            "media size does not match its signed size",
        ));
    }
    if crate::digest::sha256_hex(bytes) != image.sha256 {
        return Err(RegistryError::single(
            "media digest does not match its signed SHA-256",
        ));
    }
    let info = inspect_media_bytes(bytes)?;
    if info.media_type != image.media_type {
        return Err(RegistryError::single(
            "media bytes are not of their signed media_type",
        ));
    }
    if (info.width, info.height) != (image.width, image.height) {
        return Err(RegistryError::single(
            "media dimensions do not match their signed dimensions",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_plugin_core::raster::test_support::{jpeg, png, png_chunks, webp, webp_lossless};

    #[test]
    fn reads_every_supported_format() {
        let still = inspect_media_bytes(&png(512, 256)).unwrap();
        assert_eq!(
            (still.media_type, still.width, still.height),
            (MediaType::Png, 512, 256)
        );
        let mut progressive = jpeg(1600, 1000);
        progressive[3] = 0xc2;
        let jpeg = inspect_media_bytes(&progressive).unwrap();
        assert_eq!(
            (jpeg.media_type, jpeg.width, jpeg.height),
            (MediaType::Jpeg, 1600, 1000)
        );
        let mut lossy = vec![0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a];
        lossy.extend(800u16.to_le_bytes());
        lossy.extend(600u16.to_le_bytes());
        let lossy = inspect_media_bytes(&webp(b"VP8 ", &lossy)).unwrap();
        assert_eq!(
            (lossy.media_type, lossy.width, lossy.height),
            (MediaType::Webp, 800, 600)
        );
        let lossless = inspect_media_bytes(&webp_lossless(640, 480)).unwrap();
        assert_eq!((lossless.width, lossless.height), (640, 480));
        let large = inspect_media_bytes(&png(8192, 8192)).unwrap();
        assert_eq!((large.width, large.height), (8192, 8192));
    }

    #[test]
    fn refuses_what_chromium_may_not_show() {
        let mut ihdr = 64u32.to_be_bytes().to_vec();
        ihdr.extend(64u32.to_be_bytes());
        ihdr.extend([8, 6, 0, 0, 0]);
        let mut lossless_jpeg = jpeg(64, 64);
        lossless_jpeg[3] = 0xc3;
        let animated_webp = webp(b"VP8X", &[0x02, 0, 0, 0, 63, 0, 0, 63, 0, 0]);
        for (label, bytes) in [
            ("svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>".to_vec()),
            ("truncated", png(10, 10)[..20].to_vec()),
            ("header only", png_chunks(&[(b"IHDR", &ihdr)])),
            (
                "apng",
                png_chunks(&[
                    (b"IHDR", &ihdr),
                    (b"acTL", &[0; 8]),
                    (b"IDAT", &[0]),
                    (b"IEND", &[]),
                ]),
            ),
            ("zero sized", png(0, 10)),
            ("too large", png(8193, 10)),
            ("lossless jpeg", lossless_jpeg),
            ("jpeg without its end", jpeg(64, 64)[..15].to_vec()),
            ("animated webp", animated_webp),
            ("bare riff", b"RIFF\0\0\0\0WEBPVP8 ".to_vec()),
        ] {
            assert!(inspect_media_bytes(&bytes).is_err(), "{label}");
        }
    }

    #[test]
    fn verification_binds_size_digest_type_and_dimensions() {
        let bytes = png(64, 64);
        let image = MediaImage {
            url: String::new(),
            sha256: crate::digest::sha256_hex(&bytes),
            size: bytes.len() as u64,
            media_type: MediaType::Png,
            width: 64,
            height: 64,
            caption: None,
        };
        verify_media_bytes(&bytes, &image).unwrap();
        let mut tampered = bytes.clone();
        *tampered.last_mut().unwrap() ^= 1;
        assert!(verify_media_bytes(&tampered, &image)
            .unwrap_err()
            .to_string()
            .contains("digest"));
        for (label, bad) in [
            (
                "size",
                MediaImage {
                    size: 1,
                    ..image.clone()
                },
            ),
            (
                "type",
                MediaImage {
                    media_type: MediaType::Webp,
                    ..image.clone()
                },
            ),
            (
                "dimensions",
                MediaImage {
                    width: 65,
                    ..image.clone()
                },
            ),
        ] {
            assert!(verify_media_bytes(&bytes, &bad).is_err(), "{label}");
        }
    }
}
