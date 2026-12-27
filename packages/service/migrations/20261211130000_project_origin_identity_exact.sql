-- Origin lookups compare identities exactly, except on the forges known to
-- ignore the case of owner and repository names
-- (`remote_identity::CASE_INSENSITIVE_HOSTS`), which keep the NOCASE index of
-- 20261211110000. This index serves the exact comparisons.
CREATE INDEX IF NOT EXISTS idx_projects_origin_identity_exact
    ON projects(origin_identity);
