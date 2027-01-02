-- A conversation whose agent looks after a pull request until it is ready to
-- merge. No row, no follow-up: it is off until the user turns it on, and its
-- row goes when they turn it off or the pull request is merged or closed.
--
-- `activation` changes each time the user turns it on or resumes it, so that
-- work under way for an earlier one can no longer write here. `state` and
-- `reason` are what the user reads; `head_sha` is the commit they were decided
-- on. `announced` is set once the user was told that this pull request is
-- ready, until it stops being so.
--
-- An attempt is one message sent to the agent. `cause` names what it answers
-- (`ci:<commit>` for red checks) and is unique per pull request followed: the
-- same failure never sends the agent twice, whatever happens to the service
-- in between. Its row is written before the message goes out.
--
-- Purely additive: two new tables.
CREATE TABLE IF NOT EXISTS pr_autopilots (
    feature_id INTEGER PRIMARY KEY NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    activation TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    branch TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    detail TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    head_sha TEXT NOT NULL DEFAULT '',
    announced INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS pr_autopilot_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feature_id INTEGER NOT NULL REFERENCES pr_autopilots(feature_id) ON DELETE CASCADE,
    cause TEXT NOT NULL,
    session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    message_uuid TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (feature_id, cause)
);

CREATE INDEX IF NOT EXISTS idx_pr_autopilot_attempts_session
    ON pr_autopilot_attempts(session_id);
