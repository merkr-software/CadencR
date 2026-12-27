-- Mesh machine identity keys. Purely additive.
--
-- `mesh_nodes.identity_key`: the machine's long-lived X25519 public key
--   (base64url, 32 bytes), to which credentials issued for it through an
--   introduction are sealed. Learned at pairing or on the first contact
--   that names it, never replaced while the machine stays paired: a
--   different key for a known machine is refused. Cleared when the machine
--   is unpaired, so pairing again binds its new key. Existing rows start
--   NULL: the machine's next sync, authenticated by its node token, sets it.
ALTER TABLE mesh_nodes ADD COLUMN identity_key TEXT;
