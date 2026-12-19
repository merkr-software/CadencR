-- A project is identified across machines by its git remote. `origin_url` is
-- the folder's `remote.origin.url` (credentials removed), `origin_identity`
-- its normalized `host/owner/repo` (`domain::projects::remote_identity`).
-- Both stay NULL for a folder without an origin. Existing rows are filled by
-- a background pass after startup, never here: reading them needs git.
ALTER TABLE projects ADD COLUMN origin_url TEXT;
ALTER TABLE projects ADD COLUMN origin_identity TEXT;

-- `GET /api/projects/by-origin` and the clone endpoint look projects up by
-- identity, ignoring ASCII case (`= ? COLLATE NOCASE`): forges treat owner and
-- repository names that way, and so does a default macOS disk, where two
-- spellings would share one clone folder. Not unique: two checkouts of one
-- repository are two projects.
CREATE INDEX IF NOT EXISTS idx_projects_origin_identity
    ON projects(origin_identity COLLATE NOCASE);
