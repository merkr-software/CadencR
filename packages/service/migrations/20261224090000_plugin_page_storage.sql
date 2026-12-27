-- A custom page's own key/value store (`docs/CUSTOM_TABS.md` §11). A page
-- belongs to the workspace, so its store has no project, and
-- `plugin_tab_storage.project_id` is NOT NULL.
--
-- Purely additive: a new table, nothing existing is read or changed.
CREATE TABLE IF NOT EXISTS plugin_page_storage (
    plugin_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (plugin_id, key)
);
