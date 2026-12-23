-- A user Stop normally keeps the parent's wait armed: later guidance may still
-- produce the result. A parent that gathers several children (`follow.stop`)
-- instead hears of it, so one stopped child cannot hold the others up.
ALTER TABLE agent_session_reply_waits ADD COLUMN report_stop INTEGER NOT NULL DEFAULT 0;
-- When the child was found stopped. A quit can cut the report, and closing the
-- request a child waits on leaves no other trace: the next start reads it here.
ALTER TABLE agent_session_reply_waits ADD COLUMN stopped_at TEXT;
