-- Whether the machine that sent the message wants its turn's end back. Every
-- message it sends arms a wait (the wait keeps the turn followed there), but
-- one sent with `reply: none` must not come back as a reply because an
-- earlier message of the same conversation asked for one. Waits armed before
-- this column existed came back: they keep doing so.
ALTER TABLE mesh_peer_reply_waits ADD COLUMN deliver_reply INTEGER NOT NULL DEFAULT 1
    CHECK (deliver_reply IN (0, 1));

-- The follow's reply pages read only the waits that come back: the cursor
-- never passes the others, so they must not be scanned on every page.
CREATE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_replies
    ON mesh_peer_reply_waits(session_id, node_id, source_session_uuid, reply_seq)
    WHERE deliver_reply = 1;
