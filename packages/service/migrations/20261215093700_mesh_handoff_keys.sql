-- A conversation an agent hands to another machine (`project_spawn_session`
-- with `node`) is asked for under a key kept here before the request leaves.
-- An answer lost on the way leaves that conversation running there with no
-- link nor follow here; the key finds it again (a lookup there, or the same
-- call repeated, which the other machine answers without making a second
-- one). The row goes once the link and the follow are made.
--
-- Purely additive: a new table (one key per session, machine and request),
-- and an index for the lookup of how a conversation here was started
-- (`launch_key::started_elsewhere`). The key goes with its session.
CREATE TABLE IF NOT EXISTS mesh_handoff_keys (
    idempotency_key TEXT PRIMARY KEY NOT NULL,
    source_session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    target_node_id TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_handoff_keys_request
    ON mesh_handoff_keys(source_session_id, target_node_id, request_digest);

CREATE INDEX IF NOT EXISTS idx_mesh_spawn_requests_feature
    ON mesh_spawn_requests(feature_id);
