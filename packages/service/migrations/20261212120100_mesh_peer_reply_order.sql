-- Turn ends another machine waits for (`mesh_peer_reply_waits`) take their
-- place in the follow cursor when they end (`reply_seq`), not when they are
-- armed: a wait armed early and ended late still comes after what the
-- follower already has. And a machine waits at most once for one message, so
-- two retries of the same message share one wait.
--
-- Followers hold cursors that are wait ids: the waits already ended keep
-- their id as their place, and the next ones come after it. Duplicate waits
-- (retries that raced) are dropped, keeping the first; their copies ended
-- with the same turn, so the follower already has, or gets, that turn's end.
-- A dropped copy may have held the latest place a follower has: new places
-- also come after every wait id ever issued (`sqlite_sequence`), never below.
ALTER TABLE mesh_peer_reply_waits ADD COLUMN reply_seq INTEGER;

UPDATE mesh_peer_reply_waits SET reply_seq = id WHERE status != 'armed';

DELETE FROM mesh_peer_reply_waits
WHERE id NOT IN (
    SELECT MIN(id) FROM mesh_peer_reply_waits GROUP BY node_id, request_message_id
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_message
    ON mesh_peer_reply_waits(node_id, request_message_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_seq
    ON mesh_peer_reply_waits(reply_seq) WHERE reply_seq IS NOT NULL;

-- A follow reads its waiter's ends in place order.
CREATE INDEX IF NOT EXISTS idx_mesh_peer_reply_waits_follow
    ON mesh_peer_reply_waits(session_id, node_id, source_session_uuid, reply_seq);
