-- The goal each session's agent works towards, as its provider last reported
-- it (`docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md`, "Goals"), so that a goal is
-- still shown after a restart, while no agent runs.
--
-- `runtime_session_id` is the provider conversation the goal belongs to: a
-- rewind or another provider gives the session a new one, which has not said
-- anything of a goal yet.
--
-- `dismissed` is set once the user is done with a complete goal.
--
-- Purely additive: one new table.
CREATE TABLE IF NOT EXISTS session_goals (
    session_id INTEGER PRIMARY KEY NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    runtime_session_id TEXT NOT NULL,
    goal TEXT NOT NULL,
    dismissed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
