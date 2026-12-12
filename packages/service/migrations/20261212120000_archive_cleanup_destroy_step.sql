-- An archive that removes a worktree first runs the project's destroy commands
-- in it, as a step of its own: 'destroy_commands', before 'worktree'. SQLite
-- cannot widen the step's CHECK in place, so the table is rebuilt. Nothing
-- references it; every journal row and field is kept, and the steps after the
-- new one move one position on (run order: terminals, browser tabs, destroy
-- commands, worktree, branch). Rows of a conversation that no longer exists
-- (only possible if foreign keys were ever off) are left behind: the new
-- table's reference would refuse them and abort the startup.
--
-- `IF NOT EXISTS` keeps historical migration fixtures valid: some databases
-- were seeded past the table's own migration without it; an empty table of
-- its earlier shape converges them here.
CREATE TABLE IF NOT EXISTS feature_archive_cleanup_steps (
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    step TEXT NOT NULL CHECK (step IN ('terminals', 'browser_tabs', 'worktree', 'branch')),
    position INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN ('pending', 'running', 'interrupted', 'done', 'skipped', 'blocked', 'failed')
    ),
    force INTEGER NOT NULL DEFAULT 0,
    implied INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    message TEXT,
    detail TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (feature_id, step)
);

CREATE TABLE feature_archive_cleanup_steps_next (
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    step TEXT NOT NULL CHECK (
        step IN ('terminals', 'browser_tabs', 'destroy_commands', 'worktree', 'branch')
    ),
    -- Run order: terminals, browser tabs, destroy commands, worktree, branch.
    position INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN ('pending', 'running', 'interrupted', 'done', 'skipped', 'blocked', 'failed')
    ),
    -- The user confirmed discarding what the step would otherwise refuse to
    -- (uncommitted changes, unmerged commits).
    force INTEGER NOT NULL DEFAULT 0,
    -- Not asked for, but required by another step (removing the branch takes
    -- its worktree first); dropped from the report when there was nothing to do.
    implied INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    message TEXT,
    detail TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (feature_id, step)
);

INSERT INTO feature_archive_cleanup_steps_next
    (feature_id, step, position, status, force, implied, reason, message, detail, updated_at)
SELECT
    feature_id,
    step,
    CASE step
        WHEN 'terminals' THEN 0
        WHEN 'browser_tabs' THEN 1
        WHEN 'worktree' THEN 3
        WHEN 'branch' THEN 4
    END,
    status,
    force,
    implied,
    reason,
    message,
    detail,
    updated_at
FROM feature_archive_cleanup_steps
WHERE feature_id IN (SELECT id FROM features);

DROP TABLE feature_archive_cleanup_steps;
ALTER TABLE feature_archive_cleanup_steps_next RENAME TO feature_archive_cleanup_steps;

CREATE INDEX IF NOT EXISTS idx_feature_archive_cleanup_steps_status
    ON feature_archive_cleanup_steps (status);
