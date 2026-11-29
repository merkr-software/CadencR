//! Bounded raster validation, not a full image decoder. The whole file's
//! structure is walked: a PNG's chunks up to its final `IEND`, a JPEG's
//! segments up to an 8-bit baseline or progressive frame (and its closing
//! end-of-image marker), a WebP's RIFF chunks up to their declared length.
//! What passes is one complete still image Chromium decodes; animation
//! (APNG, animated WebP) and other frame types are refused.

/// The PNG file signature.
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// A raster format the validator reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RasterFormat {
    Png,
    Jpeg,
    Webp,
}

impl RasterFormat {
    /// The format whose signature `bytes` start with, if any.
    pub fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(PNG_SIGNATURE) {
            Some(Self::Png)
        } else if bytes.starts_with(b"\xff\xd8") {
            Some(Self::Jpeg)
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            Some(Self::Webp)
        } else {
            None
        }
    }
}

/// The largest image a caller accepts: per side, and in total pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RasterLimits {
    pub max_side: u32,
    pub max_pixels: u64,
}

/// Why bytes are not an image a caller accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RasterError {
    /// Not one complete, well-formed still image of its format, and why.
    Malformed(&'static str),
    /// A side is zero, or the image is larger than the caller's limits.
    OutOfBounds,
}

type Dimensions = (u32, u32);
type HeaderResult = Result<Dimensions, &'static str>;

/// The width and height of a complete `format` image within `limits`.
pub fn raster_dimensions(
    format: RasterFormat,
    bytes: &[u8],
    limits: RasterLimits,
) -> Result<Dimensions, RasterError> {
    let (width, height) = match format {
        RasterFormat::Png => png(bytes),
        RasterFormat::Jpeg => jpeg(bytes),
        RasterFormat::Webp => webp(bytes),
    }
    .map_err(RasterError::Malformed)?;
    if width == 0
        || height == 0
        || width > limits.max_side
        || height > limits.max_side
        || u64::from(width) * u64::from(height) > limits.max_pixels
    {
        return Err(RasterError::OutOfBounds);
    }
    Ok((width, height))
}

fn png(bytes: &[u8]) -> HeaderResult {
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err("invalid PNG signature");
    }
    let mut position = 8;
    let mut size = None;
    let mut data = false;
    while position < bytes.len() {
        let header = bytes
            .get(position..position + 8)
            .ok_or("truncated PNG chunk")?;
        let length = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let end = position
            .checked_add(12)
            .and_then(|value| value.checked_add(length))
            .ok_or("invalid PNG length")?;
        let payload = bytes
            .get(position + 8..end - 4)
            .ok_or("truncated PNG payload")?;
        bytes.get(end - 4..end).ok_or("truncated PNG CRC")?;
        match &header[4..8] {
            b"IHDR" if position == 8 && length == 13 => {
                let width = u32::from_be_bytes(payload[..4].try_into().unwrap());
                let height = u32::from_be_bytes(payload[4..8].try_into().unwrap());
                let valid_depth = match payload[9] {
                    0 => matches!(payload[8], 1 | 2 | 4 | 8 | 16),
                    2 | 4 | 6 => matches!(payload[8], 8 | 16),
                    3 => matches!(payload[8], 1 | 2 | 4 | 8),
                    _ => false,
                };
                if !valid_depth || payload[10] != 0 || payload[11] != 0 || payload[12] > 1 {
                    return Err("invalid PNG IHDR encoding");
                }
                size = Some((width, height));
            }
            b"IHDR" => return Err("invalid or duplicate PNG IHDR"),
            b"acTL" => return Err("animated PNG is not supported"),
            b"IDAT" if size.is_some() => data = true,
            b"IEND" if length == 0 && data && end == bytes.len() => {
                return size.ok_or("missing PNG IHDR")
            }
            b"IEND" => return Err("invalid PNG end chunk"),
            _ if size.is_none() => return Err("PNG must begin with IHDR"),
            _ => {}
        }
        position = end;
    }
    Err("PNG is missing image data or IEND")
}

fn jpeg(bytes: &[u8]) -> HeaderResult {
    if !bytes.starts_with(b"\xff\xd8") || !bytes.ends_with(b"\xff\xd9") {
        return Err("invalid or truncated JPEG");
    }
    let mut position = 2;
    while position < bytes.len() - 2 {
        if bytes[position] != 0xff {
            return Err("invalid JPEG marker");
        }
        while bytes.get(position) == Some(&0xff) {
            position += 1;
        }
        let marker = *bytes.get(position).ok_or("truncated JPEG marker")?;
        position += 1;
        if marker == 0xda || marker == 0xd9 {
            return Err("JPEG scan precedes dimensions");
        }
        let length = bytes
            .get(position..position + 2)
            .ok_or("truncated JPEG segment")?;
        let length = u16::from_be_bytes(length.try_into().unwrap()) as usize;
        if length < 2 {
            return Err("invalid JPEG segment length");
        }
        let payload = bytes
            .get(position + 2..position + length)
            .ok_or("truncated JPEG segment")?;
        if matches!(marker, 0xc0..=0xc2) {
            if payload.len() < 6
                || payload[0] != 8
                || !(1..=4).contains(&payload[5])
                || length != 8 + 3 * usize::from(payload[5])
            {
                return Err("invalid JPEG SOF");
            }
            let height = u16::from_be_bytes(payload[1..3].try_into().unwrap()) as u32;
            let width = u16::from_be_bytes(payload[3..5].try_into().unwrap()) as u32;
            return Ok((width, height));
        }
        position += length;
    }
    Err("JPEG is missing a supported SOF header")
}

fn webp(bytes: &[u8]) -> HeaderResult {
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WEBP") {
        return Err("invalid WebP signature");
    }
    let declared = bytes.get(4..8).ok_or("truncated WebP RIFF")?;
    if u32::from_le_bytes(declared.try_into().unwrap()) as usize + 8 != bytes.len() {
        return Err("inconsistent WebP RIFF length");
    }
    let mut position = 12;
    let mut canvas = None;
    let mut image = None;
    while position < bytes.len() {
        let header = bytes
            .get(position..position + 8)
            .ok_or("truncated WebP chunk")?;
        let length = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
        let payload = bytes
            .get(position + 8..position + 8 + length)
            .ok_or("truncated WebP payload")?;
        match &header[..4] {
            b"VP8X" if position == 12 && length == 10 => {
                if payload[0] & 0xc3 != 0 || payload[1..4] != [0; 3] {
                    return Err("invalid or animated WebP canvas");
                }
                canvas = Some((u24(&payload[4..7]) + 1, u24(&payload[7..10]) + 1));
            }
            b"VP8X" => return Err("invalid WebP extended header"),
            b"VP8 " | b"VP8L" if image.is_none() => {
                image = Some(webp_frame(&header[..4], payload)?)
            }
            b"VP8 " | b"VP8L" | b"ANIM" | b"ANMF" => {
                return Err("duplicate or animated WebP image")
            }
            _ => {}
        }
        position += 8 + length + (length % 2);
    }
    if position != bytes.len() {
        return Err("missing WebP chunk padding");
    }
    let image = image.ok_or("WebP is missing raster data")?;
    if canvas.is_some_and(|canvas| canvas != image) {
        return Err("WebP canvas and raster dimensions disagree");
    }
    Ok(image)
}

fn webp_frame(kind: &[u8], payload: &[u8]) -> HeaderResult {
    if kind == b"VP8L" {
        if payload.len() < 5 || payload[0] != 0x2f {
            return Err("invalid WebP lossless header");
        }
        let bits = u32::from_le_bytes(payload[1..5].try_into().unwrap());
        if bits >> 29 != 0 {
            return Err("unsupported WebP lossless version");
        }
        return Ok(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1));
    }
    if payload.len() < 10 || payload[0] & 1 != 0 || payload[3..6] != [0x9d, 0x01, 0x2a] {
        return Err("invalid WebP lossy frame header");
    }
    Ok((
        (u16::from_le_bytes(payload[6..8].try_into().unwrap()) & 0x3fff) as u32,
        (u16::from_le_bytes(payload[8..10].try_into().unwrap()) & 0x3fff) as u32,
    ))
}

fn u24(bytes: &[u8]) -> u32 {
    u32::from(bytes[0]) | u32::from(bytes[1]) << 8 | u32::from(bytes[2]) << 16
}

/// Complete, minimal images this validator accepts, for tests here and in
/// the crates that build on this one (`features = ["test-support"]`).
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;

#[cfg(test)]
mod tests {
    use super::test_support::{jpeg, png, png_chunks, webp, webp_lossless};
    use super::*;

    const LIMITS: RasterLimits = RasterLimits {
        max_side: 4096,
        max_pixels: 16_000_000,
    };

    fn dimensions(format: RasterFormat, bytes: &[u8]) -> Result<Dimensions, RasterError> {
        raster_dimensions(format, bytes, LIMITS)
    }

    #[test]
    fn dimensions_reject_pixel_bombs_and_truncated_raster_headers() {
        for (format, mut bytes) in [
            (RasterFormat::Png, png(4, 5)),
            (RasterFormat::Jpeg, jpeg(4, 5)),
            (RasterFormat::Webp, webp_lossless(4, 5)),
        ] {
            assert_eq!(RasterFormat::sniff(&bytes), Some(format));
            assert_eq!(dimensions(format, &bytes).unwrap(), (4, 5));
            bytes.pop();
            assert!(matches!(
                dimensions(format, &bytes),
                Err(RasterError::Malformed(_))
            ));
        }
        let out_of_bounds = Err(RasterError::OutOfBounds);
        assert_eq!(dimensions(RasterFormat::Png, &png(4097, 1)), out_of_bounds);
        assert_eq!(
            dimensions(RasterFormat::Png, &png(4096, 4096)),
            out_of_bounds
        );
        assert_eq!(
            dimensions(RasterFormat::Jpeg, &jpeg(1, 4097)),
            out_of_bounds
        );
        assert_eq!(dimensions(RasterFormat::Png, &png(0, 1)), out_of_bounds);
        assert_eq!(
            dimensions(RasterFormat::Webp, &webp_lossless(4097, 1)),
            out_of_bounds
        );
        let roomy = RasterLimits {
            max_side: 8192,
            max_pixels: 8192 * 8192,
        };
        assert_eq!(
            raster_dimensions(RasterFormat::Png, &png(8192, 4097), roomy),
            Ok((8192, 4097))
        );
        assert!(dimensions(RasterFormat::Png, b"\x89PNG\r\n\x1a\n").is_err());
        assert!(dimensions(RasterFormat::Jpeg, b"\xff\xd8\xff\xd9").is_err());
        assert_eq!(RasterFormat::sniff(b"<svg/>"), None);
    }

    #[test]
    fn only_complete_still_images_of_decodable_frames_pass() {
        let mut ihdr = 4u32.to_be_bytes().to_vec();
        ihdr.extend(5u32.to_be_bytes());
        ihdr.extend([8, 6, 0, 0, 0]);
        let header_only = png_chunks(&[(b"IHDR", &ihdr)]);
        let animated = png_chunks(&[
            (b"IHDR", &ihdr),
            (b"acTL", &[0; 8]),
            (b"IDAT", &[0]),
            (b"IEND", &[]),
        ]);
        for bytes in [header_only, animated] {
            assert!(dimensions(RasterFormat::Png, &bytes).is_err());
        }
        let mut progressive = jpeg(4, 5);
        progressive[3] = 0xc2;
        assert_eq!(dimensions(RasterFormat::Jpeg, &progressive), Ok((4, 5)));
        for frame in [0xc3, 0xc5, 0xc9, 0xcf] {
            let mut unsupported = jpeg(4, 5);
            unsupported[3] = frame;
            assert!(
                dimensions(RasterFormat::Jpeg, &unsupported).is_err(),
                "{frame:#x}"
            );
        }
        let mut twelve_bit = jpeg(4, 5);
        twelve_bit[6] = 12;
        assert!(dimensions(RasterFormat::Jpeg, &twelve_bit).is_err());
        let animated_canvas = webp(b"VP8X", &[0x02, 0, 0, 0, 3, 0, 0, 4, 0, 0]);
        assert!(dimensions(RasterFormat::Webp, &animated_canvas).is_err());
    }

    #[test]
    fn webp_supports_lossy_and_extended_headers_and_rejects_inconsistent_canvas() {
        let lossy = [0, 0, 0, 0x9d, 1, 0x2a, 4, 0, 5, 0];
        assert_eq!(
            dimensions(RasterFormat::Webp, &webp(b"VP8 ", &lossy)).unwrap(),
            (4, 5)
        );
        let mut extended = webp(b"VP8X", &[0, 0, 0, 0, 3, 0, 0, 4, 0, 0]);
        let lossless = webp_lossless(4, 5);
        extended.extend(&lossless[12..]);
        let length = (extended.len() as u32 - 8).to_le_bytes();
        extended[4..8].copy_from_slice(&length);
        assert_eq!(dimensions(RasterFormat::Webp, &extended).unwrap(), (4, 5));
        extended[24] = 7;
        assert!(dimensions(RasterFormat::Webp, &extended).is_err());
        extended[20] = 2;
        assert!(dimensions(RasterFormat::Webp, &extended).is_err());
    }
}
