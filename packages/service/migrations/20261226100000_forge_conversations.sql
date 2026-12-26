-- Conversations started about an issue or a pull request, so the page that
-- lists those can say an agent is on one and open it. `repository` is the web
-- address of the project's repository, as the page names it. `report` is what
-- the agent last said of the pull request as a whole.
CREATE TABLE IF NOT EXISTS forge_conversations (
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull')),
    repository TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL CHECK (number > 0),
    purpose TEXT NOT NULL CHECK (purpose IN ('work', 'review', 'address', 'checks')),
    report TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (feature_id, kind, repository, number)
);

CREATE INDEX IF NOT EXISTS idx_forge_conversations_subject
ON forge_conversations(repository, kind, number);

-- What an agent found while reviewing a pull request. A finding stays in
-- Cadencr: the user takes it into their own review or dismisses it. It
-- outlives the conversation that wrote it.
CREATE TABLE IF NOT EXISTS pull_request_findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feature_id INTEGER REFERENCES features(id) ON DELETE SET NULL,
    repository TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL CHECK (number > 0),
    head_sha TEXT NOT NULL,
    path TEXT NOT NULL,
    line INTEGER NOT NULL CHECK (line > 0),
    start_line INTEGER,
    side TEXT NOT NULL CHECK (side IN ('old', 'new')),
    severity TEXT NOT NULL CHECK (severity IN ('must_fix', 'should_fix', 'suggestion')),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'taken', 'dismissed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_pull_request_findings_subject
ON pull_request_findings(repository, number);

CREATE INDEX IF NOT EXISTS idx_pull_request_findings_feature
ON pull_request_findings(feature_id);
