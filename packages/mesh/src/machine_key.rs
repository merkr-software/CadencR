//! This machine's key: a long-lived X25519 key pair in `<data>/node.key`
//! (beside `node.json`, owner-only, created once like it). Peers learn its
//! public half at pairing or on first contact and pin it to the machine id.
//!
//! A credential one machine issues for another through a third one (an
//! introduction) is sealed to the recipient's key: the machine relaying it
//! can neither read nor use it. Sealing is an ephemeral-static X25519
//! exchange, HKDF-SHA256 and ChaCha20-Poly1305, the context (issuer and
//! recipient) as associated data.

use std::path::Path;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use curve25519_dalek::montgomery::MontgomeryPoint;
use rand::TryRng;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305, NONCE_LEN};
use ring::hkdf;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::identity::{create_once, open_existing};
use crate::error::AppError;

const FILE_VERSION: u32 = 1;
const SEALED_PREFIX: &str = "x25519v1";
const KDF_INFO: &[u8] = b"cadencr-mesh-sealed-credential-v1";

/// What `node.key` holds.
#[derive(Serialize, Deserialize)]
struct KeyFile {
    version: u32,
    /// The X25519 secret, base64url.
    secret: String,
}

pub struct MachineKey {
    secret: Zeroizing<[u8; 32]>,
    public: String,
}

impl std::fmt::Debug for MachineKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MachineKey")
            .field("public", &self.public)
            .finish_non_exhaustive()
    }
}

impl MachineKey {
    fn from_secret(secret: [u8; 32]) -> Self {
        let public = MontgomeryPoint::mul_base_clamped(secret).to_bytes();
        Self {
            secret: Zeroizing::new(secret),
            public: URL_SAFE_NO_PAD.encode(public),
        }
    }

    /// The key at `path`, created when there is none. Never replaced: a new
    /// key makes every peer refuse this machine until it is paired again.
    pub fn load_or_create(path: &Path) -> Result<Self, AppError> {
        if let Some(key) = read(path)? {
            return Ok(key);
        }
        let file = KeyFile {
            version: FILE_VERSION,
            secret: URL_SAFE_NO_PAD.encode(random_32()?),
        };
        let json = serde_json::to_string(&file)
            .map_err(|error| AppError::internal(format!("cannot serialize the key: {error}")))?;
        create_once(path, &json)?;
        read(path)?.ok_or_else(|| {
            AppError::internal(format!("{} vanished while it was created", path.display()))
        })
    }

    /// The public key, base64url: what adverts and pairing codes carry.
    pub fn public(&self) -> &str {
        &self.public
    }

    /// Open a credential sealed to this key for `context`.
    pub fn open(&self, context: &str, sealed: &str) -> Result<String, AppError> {
        let invalid =
            || AppError::internal(format!("a sealed credential ({context}) does not open"));
        let mut parts = sealed.split(':');
        let (Some(SEALED_PREFIX), Some(ephemeral), Some(body), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(invalid());
        };
        let ephemeral = decode_32(ephemeral).ok_or_else(invalid)?;
        let mut body = URL_SAFE_NO_PAD.decode(body).map_err(|_| invalid())?;
        let shared = MontgomeryPoint(ephemeral)
            .mul_clamped(*self.secret)
            .to_bytes();
        let own = decode_32(&self.public).ok_or_else(invalid)?;
        let key = derive(&shared, &ephemeral, &own).ok_or_else(invalid)?;
        let opened = key
            .open_in_place(
                Nonce::assume_unique_for_key([0; NONCE_LEN]),
                Aad::from(context.as_bytes()),
                &mut body,
            )
            .map_err(|_| invalid())?;
        String::from_utf8(opened.to_vec()).map_err(|_| invalid())
    }
}

/// A public key as adverts carry it, when it is one a credential can be
/// sealed to: a low-order point (whose exchange always gives zero, the
/// clamped scalar being a multiple of 8) is not.
pub fn is_public_key(value: &str) -> bool {
    decode_32(value)
        .is_some_and(|bytes| MontgomeryPoint(bytes).mul_clamped([1; 32]).to_bytes() != [0; 32])
}

/// Seal `secret` for `context` to the machine whose public key is
/// `recipient`: only that key's holder opens it.
pub fn seal_to(recipient: &str, context: &str, secret: &str) -> Result<String, AppError> {
    let recipient_bytes = decode_32(recipient)
        .ok_or_else(|| AppError::internal("the machine key to seal to is malformed"))?;
    let ephemeral_secret = Zeroizing::new(random_32()?);
    let ephemeral = MontgomeryPoint::mul_base_clamped(*ephemeral_secret).to_bytes();
    let shared = MontgomeryPoint(recipient_bytes)
        .mul_clamped(*ephemeral_secret)
        .to_bytes();
    let key = derive(&shared, &ephemeral, &recipient_bytes)
        .ok_or_else(|| AppError::internal("the machine key to seal to is not usable"))?;
    let mut sealed = secret.as_bytes().to_vec();
    // One key per ephemeral secret: a fixed nonce never repeats under it.
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key([0; NONCE_LEN]),
        Aad::from(context.as_bytes()),
        &mut sealed,
    )
    .map_err(|_| AppError::internal(format!("cannot seal a credential ({context})")))?;
    Ok(format!(
        "{SEALED_PREFIX}:{}:{}",
        URL_SAFE_NO_PAD.encode(ephemeral),
        URL_SAFE_NO_PAD.encode(sealed)
    ))
}

/// The AEAD key for one exchange; `None` for a low-order point (an
/// all-zero shared secret), which a real key never yields.
fn derive(shared: &[u8; 32], ephemeral: &[u8; 32], recipient: &[u8; 32]) -> Option<LessSafeKey> {
    if shared.iter().all(|byte| *byte == 0) {
        return None;
    }
    let mut salt = Vec::with_capacity(64);
    salt.extend_from_slice(ephemeral);
    salt.extend_from_slice(recipient);
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, &salt).extract(shared);
    let okm = prk.expand(&[KDF_INFO], &CHACHA20_POLY1305).ok()?;
    Some(LessSafeKey::new(UnboundKey::from(okm)))
}

/// A fresh public key, for tests that need a machine's key.
#[cfg(test)]
pub(crate) fn test_public_key() -> String {
    MachineKey::from_secret(random_32().unwrap())
        .public()
        .to_string()
}

fn decode_32(value: &str) -> Option<[u8; 32]> {
    URL_SAFE_NO_PAD
        .decode(value)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
}

fn random_32() -> Result<[u8; 32], AppError> {
    let mut bytes = [0u8; 32];
    rand::rngs::SysRng
        .try_fill_bytes(&mut bytes)
        .map_err(|error| AppError::internal(format!("no OS randomness: {error}")))?;
    Ok(bytes)
}

fn read(path: &Path) -> Result<Option<MachineKey>, AppError> {
    let Some(file) = open_existing(path)? else {
        return Ok(None);
    };
    let corrupt = |why: String| {
        AppError::internal(format!(
            "{} is unreadable ({why}); restore it, or remove it and pair this machine again \
             with every other one",
            path.display()
        ))
    };
    let stored: KeyFile = serde_json::from_reader(std::io::BufReader::new(file))
        .map_err(|error| corrupt(error.to_string()))?;
    if stored.version != FILE_VERSION {
        return Err(corrupt(format!("unsupported version {}", stored.version)));
    }
    let secret = decode_32(&stored.secret).ok_or_else(|| corrupt("not a key".into()))?;
    Ok(Some(MachineKey::from_secret(secret)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key_in(dir: &tempfile::TempDir) -> MachineKey {
        MachineKey::load_or_create(&dir.path().join("node.key")).unwrap()
    }

    #[test]
    fn the_key_is_created_once_owner_only_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let first = key_in(&dir);
        assert!(is_public_key(first.public()));
        assert_eq!(key_in(&dir).public(), first.public());
        let leftovers = std::fs::read_dir(dir.path()).unwrap().count();
        assert_eq!(leftovers, 1, "no staged file is left behind");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let path = dir.path().join("node.key");
            let mode = std::fs::metadata(path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn a_corrupt_key_is_reported_not_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("node.key");
        std::fs::write(&path, "{\"version\":1,\"secret\":\"short\"}").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        let error = MachineKey::load_or_create(&path).unwrap_err().to_string();
        assert!(error.contains("unreadable"), "{error}");
        assert!(std::fs::read_to_string(&path).unwrap().contains("short"));
    }

    #[test]
    fn a_sealed_credential_opens_only_with_its_key_and_context() {
        let (dir, other_dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (recipient, other) = (key_in(&dir), key_in(&other_dir));
        let sealed = seal_to(recipient.public(), "introduction:a:c", "token").unwrap();
        assert!(!sealed.contains("token"));
        assert_eq!(
            recipient.open("introduction:a:c", &sealed).unwrap(),
            "token"
        );
        assert!(other.open("introduction:a:c", &sealed).is_err());
        assert!(recipient.open("introduction:b:c", &sealed).is_err());
        let mut tampered = sealed.clone();
        tampered.pop();
        tampered.push(if sealed.ends_with('A') { 'B' } else { 'A' });
        assert!(recipient.open("introduction:a:c", &tampered).is_err());
        assert!(recipient.open("introduction:a:c", "token").is_err());
        assert_ne!(
            seal_to(recipient.public(), "c", "same").unwrap(),
            seal_to(recipient.public(), "c", "same").unwrap()
        );
    }

    #[test]
    fn a_low_order_or_malformed_key_is_never_sealed_to() {
        assert!(!is_public_key("not-a-key"));
        assert!(seal_to("not-a-key", "c", "s").is_err());
        let zero = URL_SAFE_NO_PAD.encode([0u8; 32]);
        assert!(!is_public_key(&zero));
        assert!(seal_to(&zero, "c", "s").is_err());
    }
}
