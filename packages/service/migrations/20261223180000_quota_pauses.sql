-- A conversation whose last turn a usage limit ended, and when that limit
-- resets. The user is offered to have it resumed then; nothing resumes
-- without their yes.
--
-- `schedule_id` is the resume they accepted. The link keeps a second limit
-- hit before the reset from offering, and then sending, another one. It goes
-- with its schedule: cancelling the resume settles the pause too.
--
-- `last_user_message_id` is the conversation's newest user message when the
-- turn failed: once a later one exists the user moved on, and the offer with
-- it.
--
-- Purely additive: one new table.
CREATE TABLE IF NOT EXISTS quota_pauses (
    feature_id INTEGER PRIMARY KEY NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    profile TEXT,
    resets_at INTEGER NOT NULL,
    last_user_message_id INTEGER NOT NULL,
    schedule_id INTEGER REFERENCES schedules(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_quota_pauses_session ON quota_pauses(session_id);
CREATE INDEX IF NOT EXISTS idx_quota_pauses_schedule ON quota_pauses(schedule_id);
