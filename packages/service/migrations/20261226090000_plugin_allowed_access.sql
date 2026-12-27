-- What the user allowed a plugin of several parts to do (docs/CUSTOM_TABS.md
-- §4.1): one row per permission, site, setting, secret or program, in the
-- canonical form of `AccessItem::key` (packages/plugin-core/src/tab/access.rs).
-- Every tab and page of the plugin may use it. `source` keeps a plugin being
-- built on this machine apart from an installed one of the same id.
--
-- Consents recorded before this table stay valid for their own tab or page:
-- only their hash is known, so what they allowed is not copied here.
--
-- Purely additive: one new table.
CREATE TABLE IF NOT EXISTS plugin_allowed_access (
    source TEXT NOT NULL CHECK (source IN ('local', 'marketplace')),
    plugin_id TEXT NOT NULL,
    access TEXT NOT NULL,
    allowed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source, plugin_id, access)
);
