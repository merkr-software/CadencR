-- Projects that author a plugin of several parts (`docs/MULTI_EXPORT_PLUGINS.md`,
-- "Local authoring"): the marker `authoring_target` also accepts `'plugin'`.
--
-- SQLite cannot alter a CHECK in place, and rebuilding `projects` would
-- cascade-delete every conversation (see `20261017090000_plugin_tabs.sql`,
-- which widened the same marker the same way). The two marker columns are
-- moved aside and added back with the wider CHECK; no row, child or other
-- column of `projects` is touched.
CREATE TABLE _project_authoring_marker_backup (
    project_id INTEGER PRIMARY KEY,
    authoring_target TEXT NOT NULL,
    plugin_id TEXT NOT NULL
);
INSERT INTO _project_authoring_marker_backup (project_id, authoring_target, plugin_id)
    SELECT id, authoring_target, plugin_id FROM projects WHERE authoring_target IS NOT NULL;

DROP INDEX projects_authoring_identity;
ALTER TABLE projects DROP COLUMN plugin_id;
ALTER TABLE projects DROP COLUMN authoring_target;

ALTER TABLE projects ADD COLUMN authoring_target TEXT
    CHECK (authoring_target IN ('theme', 'provider', 'tab', 'plugin'));
ALTER TABLE projects ADD COLUMN plugin_id TEXT
    CHECK ((authoring_target IS NULL) = (plugin_id IS NULL));

UPDATE projects
SET (authoring_target, plugin_id) = (
    SELECT backup.authoring_target, backup.plugin_id
    FROM _project_authoring_marker_backup backup
    WHERE backup.project_id = projects.id
)
WHERE id IN (SELECT project_id FROM _project_authoring_marker_backup);

CREATE UNIQUE INDEX projects_authoring_identity
    ON projects (authoring_target, plugin_id)
    WHERE authoring_target IS NOT NULL;

DROP TABLE _project_authoring_marker_backup;
