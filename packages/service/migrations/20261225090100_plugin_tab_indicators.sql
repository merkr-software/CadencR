-- What a custom tab shows on its button and on its conversation's sidebar row
-- (`docs/CUSTOM_TABS.md` §4.8): the last list it set, one per conversation and
-- plugin. It outlives the tab's view and a restart; a row goes when the plugin
-- clears it, its tab is closed, or the plugin is turned off or removed.
--
-- `indicators` is a JSON array of 1 to 3 `{icon, text, tone, tooltip}`, only
-- ever read and replaced as a whole.
--
-- Purely additive: one new table.
CREATE TABLE IF NOT EXISTS plugin_tab_indicators (
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    plugin_id TEXT NOT NULL,
    indicators TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (feature_id, plugin_id)
);
CREATE INDEX IF NOT EXISTS idx_plugin_tab_indicators_plugin ON plugin_tab_indicators (plugin_id);
