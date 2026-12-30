//! SQL used by the archived-thread retention walk.

/// Eligibility of the feature aliased `f`: archived, archived before the
/// window (first bind), and no message in its sessions newer than the window
/// (second bind). A macro so every statement embeds the same text and stays
/// static SQL.
macro_rules! feature_eligible_sql {
    () => {
        "f.status = 'archived' \
         AND f.archived_at <= datetime('now', ?) \
         AND NOT EXISTS ( \
           SELECT 1 FROM agent_sessions recent_s \
           JOIN agent_messages recent_m ON recent_m.session_id = recent_s.id \
           WHERE recent_s.feature_id = f.id \
             AND recent_m.created_at > datetime('now', ?) \
         )"
    };
}
pub(super) use feature_eligible_sql;

/// Features whose archive and latest-message clocks have both elapsed.
pub(super) const DUE_FEATURES_SQL: &str = concat!(
    "SELECT f.id FROM features f \
     WHERE f.archived_at IS NOT NULL AND f.compacted_at IS NULL AND ",
    feature_eligible_sql!(),
    " ORDER BY f.archived_at"
);

/// The sessions of a feature, walked one after the other.
pub(super) const FEATURE_SESSIONS_SQL: &str =
    "SELECT id FROM agent_sessions WHERE feature_id = ? ORDER BY id";

/// Select one session's candidates after a cursor, without their payloads,
/// which can each be many megabytes. Paging inside one session keeps the
/// `(session_id, id)` index order, so no batch sorts the remaining rows.
///
/// `octet_length` reads the stored size from the record header, so rows are
/// filtered without loading their content:
/// - any tool output above the text limit (`?3`) may lose images or text;
///   smaller outputs are left alone even when they hold a tiny image;
/// - Bash rows (calls and outputs) of at least `?4` bytes, the read path's
///   line count, may exceed its line tail, which needs one newline per line.
///
/// A row carries no tool name when the provider stored it only on the call, so
/// it is resolved from the matching `tool_call`.
pub(super) const SESSION_CANDIDATES_SQL: &str = r#"
SELECT id, message_type, tool_name, session_id, tool_use_id FROM (
  SELECT m.id, m.message_type, m.session_id, m.tool_use_id,
         octet_length(m.content) AS bytes,
         COALESCE(m.tool_name, (
           SELECT c.tool_name FROM agent_messages c
           WHERE c.session_id = m.session_id
             AND c.tool_use_id = m.tool_use_id
             AND c.message_type = 'tool_call'
           LIMIT 1
         )) AS tool_name
  FROM agent_messages m
  WHERE m.session_id = ?1
    AND m.id > ?2
    AND m.message_type IN ('tool_call', 'tool_result', 'tool_error')
)
WHERE (message_type <> 'tool_call' AND bytes > ?3)
   OR (tool_name = 'Bash' AND bytes >= ?4)
ORDER BY id
LIMIT ?5
"#;

/// Load one candidate payload without holding a page of large text.
pub(super) const FEATURE_MESSAGE_SQL: &str = "SELECT content FROM agent_messages WHERE id = ?";

/// Whether the sub-agent registry has a run for a call: its output is then the
/// sub-agent's report, whatever the tool is named.
pub(super) const IS_SUBAGENT_CALL_SQL: &str = "SELECT EXISTS (
  SELECT 1 FROM agent_subagent_runs WHERE session_id = ? AND tool_use_id = ?
)";

/// Whether a file-change call carries its own `patch_text`. When it does not,
/// the transcript merges the diff in from the result (`merge_tool_result_patch`),
/// so that result's diff must stay whole.
pub(super) const CALL_HAS_PATCH_SQL: &str = r#"
SELECT EXISTS (
  SELECT 1 FROM agent_messages c
  WHERE c.session_id = ? AND c.tool_use_id = ? AND c.message_type = 'tool_call'
    AND CASE WHEN json_valid(c.content)
             THEN json_type(c.content, '$.patch_text') IS NOT NULL
             ELSE 0 END
)
"#;
