-- Retention cleanup now removes images and shortens large output from every
-- tool, not only Bash. The desktop warns when a conversation it opens has lost
-- content that way, so the fact needs a marker of its own:
--
-- `compacted_at` is sweep bookkeeping. Un-archiving clears it and so does the
-- first new message (`agent_messages_reset_archived_compaction`), so it cannot
-- say whether content was removed. `content_compacted_at` is set in the same
-- transaction as each rewritten row and nothing clears it: it survives
-- un-archiving, new activity, and is copied to forks of the conversation.
ALTER TABLE features ADD COLUMN content_compacted_at TEXT;

-- Features the old sweep already walked may have lost Bash output. Deciding
-- which ones really did would scan every message they hold, at startup, on
-- databases of many gigabytes; marking every walked feature costs one pass over
-- `features` and errs toward warning.
UPDATE features
SET content_compacted_at = compacted_at
WHERE compacted_at IS NOT NULL;

-- Those features were walked under the Bash-only rules. Clearing the sweep's
-- bookkeeping lets the next cleanup apply the current rules to them; their
-- archive and quiet-period clocks are unchanged.
UPDATE features
SET compacted_at = NULL
WHERE compacted_at IS NOT NULL;
