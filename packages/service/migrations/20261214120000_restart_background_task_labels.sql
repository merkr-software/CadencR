-- What the provider calls each background task still running for a
-- conversation owed a resume (one line per task, as its agent described the
-- command, agent or monitor). NULL when the provider names none.
ALTER TABLE agent_background_work ADD COLUMN tasks TEXT;

-- The same lines, kept by the continuation that a restart or a quit opened
-- for that work: its prompt tells the agent which tasks were stopped.
ALTER TABLE restart_continuations ADD COLUMN stopped_tasks TEXT;
