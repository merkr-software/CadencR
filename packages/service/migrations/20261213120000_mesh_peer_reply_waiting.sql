-- A turn another machine waits for can end before its final answer, as a
-- local requester's can: a new prompt came while the conversation still
-- waited for background work, the two-hour ceiling passed, or its runtime
-- closed. That end is `waiting` (a partial update, no further reply).
--
-- SQLite cannot widen a CHECK in place: the table is rebuilt with every
-- wait, its id, status, body and place (`reply_seq`). Nothing references
-- this table. A wait whose conversation is gone (an orphan left while
-- foreign keys were off) goes: its cascade would have taken it. Places come
-- after every wait id and every place issued (`sqlite_sequence`, read by the
-- end of a wait): the sequence carries over the highest of both, the
-- dropped orphans' included.
CREATE TABLE mesh_peer_reply_waits_next (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    source_session_uuid TEXT NOT NULL,
    session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    request_message_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'armed'
        CHECK (status IN ('armed', 'completed', 'waiting', 'failed')),
    body TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT,
    reply_seq INTEGER
);

INSERT INTO mesh_peer_reply_waits_next
    (id, node_id, source_session_uuid, session_id, request_message_id, status, body,
     created_at, ended_at, reply_seq)
SELECT w.id, w.node_id, w.source_session_uuid, w.session_id, w.request_message_id, w.status,
       w.body, w.created_at, w.ended_at, w.reply_seq
FROM mesh_peer_reply_waits w
JOIN agent_sessions s ON s.id = w.session_id;

DELETE FROM sqlite_sequence WHERE name = 'mesh_peer_reply_waits_next';

INSERT INTO sqlite_sequence (name, seq)
SELECT 'mesh_peer_reply_waits_next', MAX(issued)
FROM (
    SELECT seq AS issued FROM sqlite_sequence WHERE name = 'mesh_peer_reply_waits'
    UNION ALL SELECT MAX(id) FROM mesh_peer_reply_waits
    UNION ALL SELECT MAX(reply_seq) FROM mesh_peer_reply_waits
)
HAVING MAX(issued) IS NOT NULL;

DROP TABLE mesh_peer_reply_waits;

ALTER TABLE mesh_peer_reply_waits_next RENAME TO mesh_peer_reply_waits;

CREATE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_session
    ON mesh_peer_reply_waits(session_id, node_id, source_session_uuid, status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_message
    ON mesh_peer_reply_waits(node_id, request_message_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_seq
    ON mesh_peer_reply_waits(reply_seq) WHERE reply_seq IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_follow
    ON mesh_peer_reply_waits(session_id, node_id, source_session_uuid, reply_seq);
