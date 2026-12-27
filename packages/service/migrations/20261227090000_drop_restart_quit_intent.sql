-- The desktop no longer records what a quit should do with its agents ahead of
-- the shutdown: it asks the service to stop or keep them, which settles each
-- `restart_continuations` row on the spot. Nothing has written this table
-- since v0.17.0, and nothing reads it now.
DROP TABLE IF EXISTS restart_quit_intent;
