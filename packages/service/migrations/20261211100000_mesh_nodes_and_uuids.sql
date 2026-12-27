-- Multi-machine foundations.
--
-- `mesh_nodes`: every CadencR machine this database knows, this one included
-- (`is_self = 1`, at most one row). The service upserts its own row at startup
-- from `<data>/node.json`; peers arrive with pairing, which fills `base_url`.
-- `capabilities` is the JSON the machine last reported (agent providers, Git,
-- whether it can execute); NULL until it was probed.
CREATE TABLE IF NOT EXISTS mesh_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    os TEXT NOT NULL,
    arch TEXT NOT NULL,
    cadencr_version TEXT NOT NULL,
    headless INTEGER NOT NULL DEFAULT 0 CHECK (headless IN (0, 1)),
    capabilities TEXT CHECK (capabilities IS NULL OR json_valid(capabilities)),
    is_self INTEGER NOT NULL DEFAULT 0 CHECK (is_self IN (0, 1)),
    base_url TEXT,
    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (is_self = 0 OR base_url IS NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_nodes_single_self
ON mesh_nodes(is_self) WHERE is_self = 1;

-- Cross-machine ids. The INTEGER ids stay local to this database; `uuid`
-- names the same conversation or session on every machine. The service sets
-- it on insert (a delegating machine passes its own); the trigger fills any
-- insert that left it out, and a set uuid never changes.
--
-- The expression is a random (version 4) UUID: SQLite's `randomblob` reads its
-- CSPRNG, and is evaluated once per row.
ALTER TABLE features ADD COLUMN uuid TEXT;

UPDATE features
SET uuid = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4'
    || substr(lower(hex(randomblob(2))), 2) || '-'
    || substr('89ab', 1 + (abs(random()) % 4), 1)
    || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
WHERE uuid IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_features_uuid ON features(uuid);

CREATE TRIGGER IF NOT EXISTS features_assign_uuid
AFTER INSERT ON features
WHEN NEW.uuid IS NULL
BEGIN
    UPDATE features
    SET uuid = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4'
        || substr(lower(hex(randomblob(2))), 2) || '-'
        || substr('89ab', 1 + (abs(random()) % 4), 1)
        || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
    WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS features_uuid_immutable
BEFORE UPDATE OF uuid ON features
WHEN OLD.uuid IS NOT NULL AND NEW.uuid IS NOT OLD.uuid
BEGIN
    SELECT RAISE(ABORT, 'features.uuid cannot change');
END;

ALTER TABLE agent_sessions ADD COLUMN uuid TEXT;

UPDATE agent_sessions
SET uuid = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4'
    || substr(lower(hex(randomblob(2))), 2) || '-'
    || substr('89ab', 1 + (abs(random()) % 4), 1)
    || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
WHERE uuid IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_sessions_uuid ON agent_sessions(uuid);

CREATE TRIGGER IF NOT EXISTS agent_sessions_assign_uuid
AFTER INSERT ON agent_sessions
WHEN NEW.uuid IS NULL
BEGIN
    UPDATE agent_sessions
    SET uuid = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4'
        || substr(lower(hex(randomblob(2))), 2) || '-'
        || substr('89ab', 1 + (abs(random()) % 4), 1)
        || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
    WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS agent_sessions_uuid_immutable
BEFORE UPDATE OF uuid ON agent_sessions
WHEN OLD.uuid IS NOT NULL AND NEW.uuid IS NOT OLD.uuid
BEGIN
    SELECT RAISE(ABORT, 'agent_sessions.uuid cannot change');
END;
