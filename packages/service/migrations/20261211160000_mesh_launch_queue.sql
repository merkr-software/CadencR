-- Launches waiting for another machine of the mesh (docs/MESH.md, "Offline
-- queue"), held by the machine the device talked to when it queued them.
-- The target is a machine id (`mesh_nodes.id`, no FK: an unpaired machine
-- fails its items rather than deleting them). `project_id` is this
-- machine's project the launch came from (its portable settings travel with
-- a clone there); the origin is copied so the item outlives the project.
--
-- `uuid` travels with the spawn as its idempotency key: a retried delivery
-- finds the conversation it created instead of creating a second one.
-- `sent_at` marks that the spawn request left: past it, cancel is refused.
--
-- Purely additive: two new tables and nullable `schedules` columns.
CREATE TABLE IF NOT EXISTS mesh_launch_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT NOT NULL UNIQUE,
    target_node_id TEXT NOT NULL,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    origin_identity TEXT NOT NULL,
    remote_url TEXT NOT NULL,
    title TEXT,
    prompt TEXT NOT NULL,
    -- JSON array of {blob, mimeType, fileName, kind}: bytes in the blob store.
    attachments TEXT,
    -- JSON `PeerBranch`: where the conversation works there.
    branch TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    thinking_level TEXT,
    permission_mode TEXT,
    access_mode TEXT,
    -- JSON `PlacementSummary` when Auto chose the target.
    placement TEXT,
    requested_by_kind TEXT NOT NULL CHECK (requested_by_kind IN ('device', 'node')),
    requested_by TEXT NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id) ON DELETE SET NULL,
    state TEXT NOT NULL DEFAULT 'waiting'
        CHECK (state IN ('waiting', 'delivering', 'delivered', 'failed', 'cancelled', 'skipped')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    sent_at TEXT,
    last_error_code TEXT,
    last_error TEXT,
    -- JSON: the error's public details (the peer's code, a clone error).
    last_error_details TEXT,
    delivered_session_uuid TEXT,
    delivered_conversation_uuid TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_mesh_launch_queue_state
    ON mesh_launch_queue(state, target_node_id);

-- A schedule's launches: a newer fire replaces the one not yet sent.
CREATE INDEX IF NOT EXISTS idx_mesh_launch_queue_schedule
    ON mesh_launch_queue(schedule_id) WHERE schedule_id IS NOT NULL;

-- On the receiving machine: spawns another machine asked for under an
-- idempotency key: the conversation created for it once its row exists
-- (feature_id), then the answer (or why it could not be completed).
CREATE TABLE IF NOT EXISTS mesh_spawn_requests (
    idempotency_key TEXT PRIMARY KEY,
    from_node_id TEXT NOT NULL,
    feature_id INTEGER,
    response TEXT,
    failure TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Where a schedule runs: NULL this machine, a machine id, or 'auto'.
ALTER TABLE schedules ADD COLUMN target_node_id TEXT;
-- The conversation whose agent created a schedule that starts conversations
-- elsewhere (`project_create_schedule {node}`): it may list and change it.
ALTER TABLE schedules ADD COLUMN created_by_feature_id INTEGER
    REFERENCES features(id) ON DELETE SET NULL;
-- Why the service paused it (its target machine was unpaired).
ALTER TABLE schedules ADD COLUMN paused_reason TEXT;
-- A run elsewhere: its machine, the queued launch carrying it, and the
-- conversation (cross-machine uuid) once delivered. `last_status` keeps its
-- CHECK: a run handed to the queue is `sent`, and fails later if its launch
-- does.
ALTER TABLE schedules ADD COLUMN last_node_id TEXT;
ALTER TABLE schedules ADD COLUMN last_queue_uuid TEXT;
ALTER TABLE schedules ADD COLUMN last_conversation_uuid TEXT;
