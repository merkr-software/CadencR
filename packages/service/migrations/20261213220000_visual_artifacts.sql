-- HTML visuals an agent draws with `project_visual_create` and changes with
-- `project_visual_edit`. A visual belongs to the conversation (feature) that
-- created it; each change is a new immutable version. Versions form a tree:
-- `parent_version` is the version an edit was based on, which need not be the
-- latest one (rewind and fork can edit an older version).
CREATE TABLE IF NOT EXISTS visual_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    created_by_session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_visual_artifacts_feature
ON visual_artifacts(feature_id);

CREATE INDEX IF NOT EXISTS idx_visual_artifacts_created_by_session
ON visual_artifacts(created_by_session_id);

-- `html` stays the last column: scans and foreign-key checks read the columns
-- before it without loading a large document.
CREATE TABLE IF NOT EXISTS visual_artifact_versions (
    visual_id INTEGER NOT NULL REFERENCES visual_artifacts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 1),
    parent_version INTEGER,
    session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    title TEXT NOT NULL,
    html TEXT NOT NULL,
    PRIMARY KEY (visual_id, version)
);

CREATE INDEX IF NOT EXISTS idx_visual_artifact_versions_session
ON visual_artifact_versions(session_id);
