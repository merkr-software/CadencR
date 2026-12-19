-- Following a conversation across machines of the mesh.
--
-- `mesh_peer_reply_waits` lives on the machine that runs the conversation:
-- a conversation of another machine (`node_id` + `source_session_uuid`, no
-- FK: an unpaired machine keeps its history) waits for the turn that answers
-- `request_message_id`. Its end is recorded
-- here, then read by that machine's follow loop
-- (`POST /api/mesh/sessions/{session_uuid}/follow`).
--
-- `agent_session_remote_follows` lives on the machine that follows: what a
-- conversation here follows of one on another machine, what it last saw
-- there and what it already delivered to its agent (so a restart on either
-- side never delivers twice).
--
-- Purely additive.
CREATE TABLE IF NOT EXISTS mesh_peer_reply_waits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    source_session_uuid TEXT NOT NULL,
    session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    request_message_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'armed' CHECK (status IN ('armed', 'completed', 'failed')),
    body TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_session
    ON mesh_peer_reply_waits(session_id, node_id, source_session_uuid, status);

CREATE TABLE IF NOT EXISTS agent_session_remote_follows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    session_uuid TEXT NOT NULL,
    follow_gates INTEGER NOT NULL DEFAULT 1,
    follow_completion INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'running'
        CHECK (state IN ('running', 'waiting', 'done', 'failed', 'gone')),
    title TEXT,
    pending_gates TEXT NOT NULL DEFAULT '[]',
    delivered_gates TEXT NOT NULL DEFAULT '[]',
    replies_through INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    ended_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (source_session_id, node_id, session_uuid)
);

CREATE INDEX IF NOT EXISTS idx_agent_session_remote_follows_open
    ON agent_session_remote_follows(ended_at);
