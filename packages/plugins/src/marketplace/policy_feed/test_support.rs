//! Signed policy envelopes for the tests of every kind that polls a feed.

use base64::Engine as _;
use cadencr_agents::providers::installed::managed::trust::{ManagedTrustStore, TrustedIndexKey};
use cadencr_agents::providers::installed::managed::{
    ManagedIndexSignature, ManagedSignatureAlgorithm,
};
use chrono::{SecondsFormat, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{json, Value};

use super::Envelope;

/// Now plus `offset_minutes`, as a canonical policy timestamp.
pub fn at(offset_minutes: i64) -> String {
    (Utc::now() + chrono::Duration::minutes(offset_minutes))
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn signed_with(signed: Value, seed: u8, key_id: &str) -> Envelope {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let value = base64::engine::general_purpose::STANDARD.encode(
        key.sign(&cadencr_registry_core::canonical_json_bytes(&signed))
            .to_bytes(),
    );
    Envelope {
        signed,
        signature: ManagedIndexSignature {
            algorithm: ManagedSignatureAlgorithm::Ed25519,
            key_id: key_id.into(),
            value,
        },
    }
}

/// A `kind` policy generated `offset_minutes` from now, valid for an
/// hour, signed by the legacy single-key trust it returns (key `test`,
/// seed 19).
pub fn signed(kind: &str, offset_minutes: i64, entries: Value) -> (Envelope, ManagedTrustStore) {
    let signed = json!({"schema_version":1,"kind":kind,"generated_at":at(offset_minutes),"expires_at":at(60),"entries":entries});
    let key = SigningKey::from_bytes(&[19; 32]).verifying_key().to_bytes();
    (
        signed_with(signed, 19, "test"),
        ManagedTrustStore::new([TrustedIndexKey::new("test", key).unwrap()]),
    )
}

/// The same payload signed by `current-b` (seed 23).
pub fn resign_b(envelope: Envelope) -> Envelope {
    signed_with(envelope.signed, 23, "current-b")
}
