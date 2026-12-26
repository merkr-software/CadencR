//! Bearer tokens the service hands out: minted, then kept only as hashes.
//!
//! Tokens are 256-bit CSPRNG values, stored as `hex(sha256(pepper || raw))`.
//! High-entropy randoms don't need a slow KDF — a keyed hash is sufficient.

use base64::Engine;
use rand::TryRng;
use sha2::{Digest, Sha256};
use std::fmt::Write;

/// Mint a fresh 256-bit token (URL-safe base64, no padding — safe in a
/// `Sec-WebSocket-Protocol` token and a URL).
pub fn mint_raw_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::SysRng
        .try_fill_bytes(&mut bytes)
        .expect("OS random source should be available");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// `hex(sha256(pepper || raw))`.
pub fn hash_token(pepper: &[u8], raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(pepper);
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        write!(hex, "{byte:02x}").expect("writing to a String cannot fail");
    }
    hex
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_is_deterministic_and_pepper_sensitive() {
        let raw = mint_raw_token();
        assert_eq!(hash_token(b"pepper-a", &raw), hash_token(b"pepper-a", &raw));
        assert_ne!(hash_token(b"pepper-a", &raw), hash_token(b"pepper-b", &raw));
    }

    #[test]
    fn minted_tokens_are_distinct_and_long() {
        let a = mint_raw_token();
        let b = mint_raw_token();
        assert_ne!(a, b);
        // 32 bytes base64url-no-pad => 43 chars.
        assert_eq!(a.len(), 43);
    }
}
