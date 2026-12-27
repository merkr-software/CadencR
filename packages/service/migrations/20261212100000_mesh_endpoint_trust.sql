-- Mesh security bookkeeping. Purely additive.
--
-- `mesh_nodes.endpoint_from_self`: 1 when the stored `urls` and `fingerprint`
--   were stated by the machine itself (its own sync, its pairing answer),
--   0 when they came from a relay. Only a machine's own word admits its
--   origins to the browser allowlist and allows the system-trust fallback
--   for its DNS names. Existing rows start at 0: the next direct sync sets it.
-- `mesh_nodes.revocations_sent_at`: when this machine last started a sync
--   the peer acknowledged (RFC 3339 UTC, ms): every revocation changed before
--   it was delivered there. NULL: none yet.
ALTER TABLE mesh_nodes ADD COLUMN endpoint_from_self INTEGER NOT NULL DEFAULT 0
    CHECK (endpoint_from_self IN (0, 1));
ALTER TABLE mesh_nodes ADD COLUMN revocations_sent_at TEXT;

-- `mesh_revocations.changed_at`: when this machine last changed the record
-- (RFC 3339 UTC, ms), compared with `revocations_sent_at`. Existing records
-- stay NULL: they predate the bookkeeping and never hold an unpairing back
-- (every sync still carries them).
ALTER TABLE mesh_revocations ADD COLUMN changed_at TEXT;

-- `mesh_node_tokens.introduced_by`: the machine that asked for the token
-- (`POST /api/mesh/introduce`); NULL for a token minted for the machine
-- itself. Unpairing that machine revokes the tokens it obtained.
ALTER TABLE mesh_node_tokens ADD COLUMN introduced_by TEXT;
CREATE INDEX IF NOT EXISTS idx_mesh_node_tokens_introduced_by
ON mesh_node_tokens(introduced_by) WHERE introduced_by IS NOT NULL AND revoked_at IS NULL;
