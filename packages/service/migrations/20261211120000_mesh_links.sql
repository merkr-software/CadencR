-- The mesh between machines: pairing links, node tokens, mesh-wide
-- revocations and devices that work on every machine.
--
-- Purely additive. `remote_devices.uuid` is backfilled with a random v4 UUID
-- (same expression as `20261211100000_mesh_nodes_and_uuids`) so a device has
-- one identity on every machine and a revocation can name it everywhere.

-- What this machine needs to reach and authenticate a peer, and what the
-- machine itself advertises on its own row:
-- `urls`: JSON array of `https://host[:port]` the machine answers on;
-- `fingerprint`: SHA-256 of its TLS certificate, pinned by every caller;
-- `outbound_token`: the node token the peer minted for this machine, sealed
--   with the machine's remote pepper (never stored in clear);
-- `advert_version`: the peer's own `updated_at` for the description we hold,
--   so a stale description relayed by a third machine never overwrites a
--   newer one;
-- `paired_at`: when this machine last paired with the peer (a pairing lifts
--   an older unpairing);
-- `last_error`: why the last call to the peer failed, NULL after a success.
ALTER TABLE mesh_nodes ADD COLUMN urls TEXT CHECK (urls IS NULL OR json_valid(urls));
ALTER TABLE mesh_nodes ADD COLUMN fingerprint TEXT;
ALTER TABLE mesh_nodes ADD COLUMN outbound_token TEXT;
ALTER TABLE mesh_nodes ADD COLUMN advert_version TEXT;
ALTER TABLE mesh_nodes ADD COLUMN paired_at TEXT;
ALTER TABLE mesh_nodes ADD COLUMN last_error TEXT;

-- Tokens this machine minted for peers to call it, hashed like device tokens.
-- Accepted only on the remote listener, through `X-Cadencr-Node-Token`, and
-- only on the routes their scopes name. One active token per peer: minting a
-- new one revokes the previous ones.
CREATE TABLE IF NOT EXISTS mesh_node_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL CHECK (json_valid(scopes)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_mesh_node_tokens_active_node
ON mesh_node_tokens(node_id) WHERE revoked_at IS NULL;

-- Mesh-wide revocations, exchanged by every sync. `kind` 'device' names a
-- `remote_devices.uuid` and is permanent; 'node' names a machine the user
-- unpaired, lifted only by pairing with it again (`lifted_at`). A subject is
-- revoked while `lifted_at` is NULL or not later than `revoked_at`, so a
-- revocation wins a tie. Timestamps are RFC 3339 UTC with milliseconds.
CREATE TABLE IF NOT EXISTS mesh_revocations (
    kind TEXT NOT NULL CHECK (kind IN ('device', 'node')),
    subject TEXT NOT NULL,
    revoked_at TEXT NOT NULL,
    lifted_at TEXT,
    -- The machine where the user revoked (or paired again).
    origin_node_id TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (kind, subject)
);

-- Device tokens a peer provisioned for a device through this machine, sealed
-- like `outbound_token`, so the device bundle hands the same token out again
-- instead of minting one per call.
CREATE TABLE IF NOT EXISTS mesh_device_grants (
    device_uuid TEXT NOT NULL,
    node_id TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (device_uuid, node_id)
);

-- One identity per device across machines. A device paired here gets a fresh
-- uuid; one provisioned by a peer keeps the uuid it has on its own machine,
-- so several rows can share a uuid (one per provisioning machine).
-- `provisioned_by` is the peer that provisioned the row, NULL when the device
-- paired here.
ALTER TABLE remote_devices ADD COLUMN uuid TEXT;
ALTER TABLE remote_devices ADD COLUMN provisioned_by TEXT;

UPDATE remote_devices
SET uuid = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4'
    || substr(lower(hex(randomblob(2))), 2) || '-'
    || substr('89ab', 1 + (abs(random()) % 4), 1)
    || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
WHERE uuid IS NULL;

CREATE INDEX IF NOT EXISTS idx_remote_devices_uuid ON remote_devices(uuid);

CREATE TRIGGER IF NOT EXISTS remote_devices_assign_uuid
AFTER INSERT ON remote_devices
WHEN NEW.uuid IS NULL
BEGIN
    UPDATE remote_devices
    SET uuid = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4'
        || substr(lower(hex(randomblob(2))), 2) || '-'
        || substr('89ab', 1 + (abs(random()) % 4), 1)
        || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
    WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS remote_devices_uuid_immutable
BEFORE UPDATE OF uuid ON remote_devices
WHEN OLD.uuid IS NOT NULL AND NEW.uuid IS NOT OLD.uuid
BEGIN
    SELECT RAISE(ABORT, 'remote_devices.uuid cannot change');
END;
