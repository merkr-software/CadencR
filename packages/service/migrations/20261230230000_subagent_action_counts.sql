-- The Claude CLI stopped counting the `SubagentHandback` call in a sub-agent's
-- tool-use total in mid-November 2026, while Cadencr still took it off: runs
-- recorded since then show one action too few.
--
-- A run is corrected only when its saved calls prove it: it handed its report
-- back, and its count is exactly one short of the other calls saved under it.
-- Runs whose calls were trimmed, or that differ in any other way, stay as is.
UPDATE agent_subagent_runs
SET tool_use_count = tool_use_count + 1
WHERE EXISTS (
    SELECT 1 FROM agent_messages AS handback
    WHERE handback.session_id = agent_subagent_runs.session_id
      AND handback.parent_tool_use_id = agent_subagent_runs.tool_use_id
      AND handback.message_type = 'tool_call'
      AND handback.tool_name = 'SubagentHandback'
)
AND tool_use_count + 1 = (
    SELECT COUNT(*) FROM agent_messages AS call
    WHERE call.session_id = agent_subagent_runs.session_id
      AND call.parent_tool_use_id = agent_subagent_runs.tool_use_id
      AND call.message_type = 'tool_call'
      AND call.tool_name <> 'SubagentHandback'
);
