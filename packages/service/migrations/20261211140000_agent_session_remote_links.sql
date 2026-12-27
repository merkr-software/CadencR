-- A link from a conversation of this machine to one on another machine of
-- the mesh: a handoff or a spawn there. `agent_session_links` cannot hold it
-- (its target is a local row). The target is named by the machine's id
-- (`mesh_nodes.id`, no FK: an unpaired machine keeps its history) and the
-- conversation's cross-machine id (`agent_sessions.uuid` over there).
--
-- Purely additive.
CREATE TABLE IF NOT EXISTS agent_session_remote_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    target_node_id TEXT NOT NULL,
    target_session_uuid TEXT NOT NULL,
    link_type TEXT NOT NULL CHECK (link_type IN ('spawned', 'handoff')),
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (source_session_id, target_node_id, target_session_uuid, link_type)
);

CREATE INDEX IF NOT EXISTS idx_agent_session_remote_links_target
    ON agent_session_remote_links(target_node_id, target_session_uuid);
