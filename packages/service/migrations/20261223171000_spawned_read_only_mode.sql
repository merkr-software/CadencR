-- The mode a `read_only` spawn put the session in. Its parent chose it, so it is
-- not remembered as the user's last one when they write to that session.
ALTER TABLE agent_sessions ADD COLUMN spawned_read_only_mode TEXT;
