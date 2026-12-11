//! Sealing for credentials this machine must present to others (the node
//! token a peer minted for it, device tokens a peer provisioned through it).
//!
//! Tokens this machine verifies are stored hashed; these it has to send, so
//! they are stored encrypted (ChaCha20-Poly1305) with a key derived from the
//! remote pepper, which lives on disk outside the database: a database copy
//! alone yields none. The row's context is the associated data, so a sealed
//! value cannot be moved to another row.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::TryRng;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305, NONCE_LEN};
use ring::hmac;

use crate::error::AppError;

const PREFIX: &str = "v1";

fn key(pepper: &[u8]) -> Result<LessSafeKey, AppError> {
    let derived = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA256, pepper),
        b"cadencr-mesh-seal",
    );
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, derived.as_ref())
        .map_err(|_| AppError::internal("cannot derive the mesh sealing key"))?;
    Ok(LessSafeKey::new(unbound))
}

/// Seal `secret` for the row named by `context`.
pub fn seal(pepper: &[u8], context: &str, secret: &str) -> Result<String, AppError> {
    let mut nonce = [0u8; NONCE_LEN];
    rand::rngs::SysRng
        .try_fill_bytes(&mut nonce)
        .map_err(|error| AppError::internal(format!("no OS randomness to seal with: {error}")))?;
    let mut sealed = secret.as_bytes().to_vec();
    key(pepper)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(context.as_bytes()),
            &mut sealed,
        )
        .map_err(|_| AppError::internal(format!("cannot seal a mesh credential ({context})")))?;
    Ok(format!(
        "{PREFIX}:{}:{}",
        URL_SAFE_NO_PAD.encode(nonce),
        URL_SAFE_NO_PAD.encode(sealed)
    ))
}

/// The secret sealed for `context`, or an error when the value was sealed
/// with another pepper or for another row.
pub fn unseal(pepper: &[u8], context: &str, sealed: &str) -> Result<String, AppError> {
    let invalid = || {
        AppError::internal(format!(
            "a stored mesh credential ({context}) is unreadable"
        ))
    };
    let mut parts = sealed.split(':');
    let (Some(PREFIX), Some(nonce), Some(body), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid());
    };
    let nonce: [u8; NONCE_LEN] = URL_SAFE_NO_PAD
        .decode(nonce)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(invalid)?;
    let mut body = URL_SAFE_NO_PAD.decode(body).map_err(|_| invalid())?;
    let opened = key(pepper)?
        .open_in_place(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(context.as_bytes()),
            &mut body,
        )
        .map_err(|_| invalid())?;
    String::from_utf8(opened.to_vec()).map_err(|_| invalid())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sealed_secret_opens_only_with_its_pepper_and_context() {
        let secret = "x".repeat(43) + "é-and-more-than-one-block-of-thirty-two-bytes";
        let sealed = seal(b"pepper", "outbound:node", &secret).unwrap();
        assert!(!sealed.contains(&secret));
        assert_eq!(unseal(b"pepper", "outbound:node", &sealed).unwrap(), secret);
        assert!(unseal(b"other", "outbound:node", &sealed).is_err());
        assert!(unseal(b"pepper", "outbound:other", &sealed).is_err());
        assert!(unseal(b"pepper", "outbound:node", "v1:zz:00").is_err());
        assert!(unseal(b"pepper", "outbound:node", "plain").is_err());
    }

    #[test]
    fn sealing_twice_gives_different_values() {
        assert_ne!(
            seal(b"p", "c", "same").unwrap(),
            seal(b"p", "c", "same").unwrap()
        );
    }
}
