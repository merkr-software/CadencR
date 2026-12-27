-- A project's preferred machine, one value across the mesh (docs/MESH.md,
-- "Placement" and "Sync").
--
-- `mesh_project_pins`: the latest change of the `preferred_machine` setting
-- for a repository, keyed by the origin identity's lookup key, as every
-- machine exchanges it. `node_id` is empty for "no preference". Kept for
-- repositories this machine does not hold yet, so a later clone picks it up.
--
-- `mesh_project_pin_baselines`: per local project, the value its settings
-- file held when this machine last brought it in line with the record. A
-- file that differs from it was changed here (UI, MCP, an editor); a record
-- that differs from it was changed elsewhere.
--
-- Purely additive: two new tables. A baseline goes with its project.
CREATE TABLE IF NOT EXISTS mesh_project_pins (
    origin_key TEXT PRIMARY KEY NOT NULL,
    node_id TEXT NOT NULL,
    changed_at TEXT NOT NULL,
    changed_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mesh_project_pin_baselines (
    project_id INTEGER PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    origin_key TEXT NOT NULL,
    node_id TEXT NOT NULL
);
