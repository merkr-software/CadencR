-- A client's key for a conversation it asked this machine to create
-- (`POST /api/features {launch_key}`; docs/MESH.md, "Remote conversations").
-- A request repeated after its answer was lost finds the conversation the
-- first one made instead of creating another, and
-- `GET /api/features/by-launch-key/{key}` tells whether it was made at all.
--
-- Purely additive: a new table. The key goes with its conversation.
CREATE TABLE IF NOT EXISTS feature_launch_keys (
    launch_key TEXT PRIMARY KEY NOT NULL,
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_feature_launch_keys_feature
    ON feature_launch_keys(feature_id);
