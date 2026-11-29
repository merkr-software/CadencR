//! The smallest complete images [`super::raster_dimensions`] accepts. Chunk
//! CRCs and pixel data are zeros: the validator walks structure, it never
//! decodes.

/// A PNG of `width` × `height`: `IHDR` (8-bit RGBA), one `IDAT`, `IEND`.
pub fn png(width: u32, height: u32) -> Vec<u8> {
    png_with_data(width, height, 1)
}

/// [`png`] whose `IDAT` carries `data` bytes, so tests can vary an image's
/// bytes and size without changing what it is.
pub fn png_with_data(width: u32, height: u32, data: usize) -> Vec<u8> {
    let mut ihdr = width.to_be_bytes().to_vec();
    ihdr.extend(height.to_be_bytes());
    ihdr.extend([8, 6, 0, 0, 0]);
    let data = vec![0; data];
    png_chunks(&[(b"IHDR", &ihdr), (b"IDAT", &data), (b"IEND", &[])])
}

/// The PNG signature followed by `chunks`, each `(type, payload)`.
pub fn png_chunks(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    for (name, payload) in chunks {
        bytes.extend((payload.len() as u32).to_be_bytes());
        bytes.extend(*name);
        bytes.extend(*payload);
        bytes.extend([0; 4]);
    }
    bytes
}

/// A baseline (SOF0) 8-bit grayscale JPEG of `width` × `height`.
pub fn jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut bytes = vec![0xff, 0xd8, 0xff, 0xc0, 0, 11, 8];
    bytes.extend(height.to_be_bytes());
    bytes.extend(width.to_be_bytes());
    bytes.extend([1, 1, 0x11, 0, 0xff, 0xd9]);
    bytes
}

/// A RIFF WebP holding one `kind` chunk of `payload`, padded to even length.
pub fn webp(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut body = b"WEBP".to_vec();
    body.extend(kind);
    body.extend((payload.len() as u32).to_le_bytes());
    body.extend(payload);
    if payload.len() % 2 == 1 {
        body.push(0);
    }
    let mut bytes = b"RIFF".to_vec();
    bytes.extend((body.len() as u32).to_le_bytes());
    bytes.extend(body);
    bytes
}

/// A lossless (`VP8L`) WebP of `width` × `height`, each 1 to 16384.
pub fn webp_lossless(width: u32, height: u32) -> Vec<u8> {
    let bits = (width - 1) | ((height - 1) << 14);
    let mut payload = vec![0x2f];
    payload.extend(bits.to_le_bytes());
    webp(b"VP8L", &payload)
}
