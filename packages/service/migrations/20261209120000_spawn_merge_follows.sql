-- A child spawned with `follow.merge`: CadencR merges its branch into its base
-- branch when its turn ends, and the parent gets one reply once every such
-- child it spawned has settled (merged or failed), instead of one per child.
CREATE TABLE IF NOT EXISTS agent_spawn_merge_follows (
    responder_session_id INTEGER PRIMARY KEY REFERENCES agent_sessions(id) ON DELETE CASCADE,
    requester_session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    base_branch TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'working' CHECK (status IN ('working', 'landing', 'merged', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    -- Where the base branch is checked out after a merge: the lead works there.
    checkout TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    settled_at TEXT,
    reported_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_agent_spawn_merge_follows_requester
ON agent_spawn_merge_follows(requester_session_id, status);
