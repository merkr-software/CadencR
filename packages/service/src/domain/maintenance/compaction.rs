//! The lossy transform used by archived-conversation retention.
//!
//! Every tool's **output** (`tool_result` / `tool_error` rows) loses its inline
//! images and has oversized text shortened to its head and tail around an
//! explicit marker — see [`payload`] for the exact rules and limits. Two
//! outputs keep more:
//!
//! - A sub-agent carrier's result keeps every text: the desktop shows it as
//!   the sub-agent's report. Only its images go. A carrier is a `Task` /
//!   `Agent` call, or any call the sub-agent registry has a run for.
//! - A file-change result that is the transcript's only copy of its diff keeps
//!   that diff whole.
//!
//! A Bash output first gets the read path's 200-line tail, which the
//! transcript already showed. The byte limit applies on top only to what that
//! tail leaves above it, such as a Bash result stored as content blocks, which
//! the read path does not tail.
//!
//! Tool **inputs** (`tool_call` rows: commands, patches, file paths) are never
//! shortened. The one rewrite of a `tool_call` predates this pass and does not
//! touch an input: a Bash call row that still carries a copy of its output has
//! that copy tail-cut exactly like the read path, leaving `command` intact.

mod payload;

use crate::domain::agents::adapter::is_subagent_tool_name;
use crate::domain::sessions::repository::truncation::{
    is_bash_tool_name, truncate_bash_output, BASH_OUTPUT_MAX_LINES,
};

use tokio::task::JoinError;

use payload::Keep;
pub(super) use payload::TEXT_LIMIT;

#[cfg(test)]
pub(super) use payload::IMAGE_PLACEHOLDER;

pub(super) struct CompactedSnapshot {
    pub original: String,
    pub replacement: String,
}

/// Which side of a tool exchange a stored row holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ToolRow {
    /// `tool_call`: the arguments the agent sent.
    Call,
    /// `tool_result` / `tool_error`: what the tool returned. `keep_diff` marks
    /// a file-change result that is the transcript's only copy of its diff
    /// (see [`payload::Keep::Diff`]); `subagent` one whose call the sub-agent
    /// registry has a run for.
    Output { keep_diff: bool, subagent: bool },
}

/// Why compacting a feature stopped: its rows could not be read or written,
/// or the off-runtime compaction of one message panicked.
#[derive(Debug, thiserror::Error)]
pub(super) enum CompactionError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("compaction task failed: {0}")]
    Task(#[source] JoinError),
}

/// The compacted representation when it differs, otherwise `None`.
pub(super) fn compact_content(
    content: &str,
    tool_name: Option<&str>,
    row: ToolRow,
) -> Option<String> {
    let is_bash = is_bash_tool_name(tool_name);
    let bash = is_bash
        .then(|| truncate_bash_output(content, BASH_OUTPUT_MAX_LINES))
        .filter(|(_, was_truncated)| *was_truncated)
        .map(|(truncated, _)| truncated);
    let ToolRow::Output {
        keep_diff,
        subagent,
    } = row
    else {
        return bash;
    };
    let current = bash.as_deref().unwrap_or(content);
    // Like the candidate query: a Bash output under the text limit is
    // selected for its line count only, so it gets only the line tail.
    if is_bash && current.len() <= TEXT_LIMIT {
        return bash;
    }
    let keep = if subagent || tool_name.is_some_and(is_subagent_tool_name) {
        Keep::Text
    } else if keep_diff {
        Keep::Diff
    } else {
        Keep::Nothing
    };
    payload::strip_output(current, keep).or(bash)
}

/// Keep large JSON/string work off the async runtime while preserving the exact
/// snapshot that produced the compacted value. The retention writer uses that
/// snapshot for a compare-and-set update, so a live shell cannot be overwritten
/// by work computed from older output. `Ok(None)`: nothing to compact.
pub(super) async fn compact_content_async(
    content: String,
    tool_name: Option<String>,
    row: ToolRow,
) -> Result<Option<CompactedSnapshot>, CompactionError> {
    off_runtime(move || {
        compact_content(&content, tool_name.as_deref(), row).map(|replacement| CompactedSnapshot {
            original: content,
            replacement,
        })
    })
    .await
}

/// A panic in `work` fails the feature's compaction instead of reading as
/// "nothing to compact".
async fn off_runtime<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, CompactionError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(CompactionError::Task)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OUTPUT: ToolRow = ToolRow::Output {
        keep_diff: false,
        subagent: false,
    };

    fn huge_log() -> String {
        (0..5_000)
            .map(|line| format!("line {line} of a very long build log"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[tokio::test]
    async fn a_panicking_compaction_is_an_error_not_a_skipped_message() {
        let result =
            off_runtime(|| -> Option<CompactedSnapshot> { panic!("transform exploded") }).await;
        let error = result
            .err()
            .expect("a panic must not read as nothing to compact");
        assert!(matches!(error, CompactionError::Task(_)), "{error:?}");
        assert!(
            error.to_string().starts_with("compaction task failed: "),
            "{error}"
        );
    }

    #[tokio::test]
    async fn compacts_a_long_output_off_the_runtime() {
        let snapshot = compact_content_async(huge_log(), Some("Read".into()), OUTPUT)
            .await
            .unwrap()
            .expect("a long output is compacted");
        assert_eq!(snapshot.original, huge_log());
        assert!(snapshot.replacement.len() < snapshot.original.len());
        assert!(compact_content_async("short".into(), None, OUTPUT)
            .await
            .unwrap()
            .is_none());
    }

    #[test]
    fn bash_output_keeps_the_read_path_tail() {
        let content = serde_json::json!({
            "command": "pnpm build",
            "aggregatedOutput": huge_log(),
        })
        .to_string();
        let (displayed, was_truncated) = truncate_bash_output(&content, BASH_OUTPUT_MAX_LINES);

        assert!(was_truncated);
        // The tail is under the byte limit, so nothing more is removed.
        assert_eq!(
            compact_content(&content, Some("Bash"), OUTPUT),
            Some(displayed)
        );
    }

    #[test]
    fn bash_output_in_content_blocks_gets_the_byte_limit() {
        let content = serde_json::json!([{ "type": "text", "text": huge_log() }]).to_string();
        let compacted = compact_content(&content, Some("Bash"), OUTPUT).expect("byte limit");
        assert!(compacted.len() < TEXT_LIMIT);
        assert!(serde_json::from_str::<serde_json::Value>(&compacted).is_ok());
    }

    /// The desktop shows a sub-agent's report from its carrier's result, so
    /// that text is what the agent wrote: only its images may go.
    #[test]
    fn a_sub_agent_report_keeps_its_text_and_loses_only_images() {
        let report = huge_log();
        let text_only = serde_json::json!([{ "type": "text", "text": report }]).to_string();
        for carrier in ["Task", "Agent"] {
            assert!(
                compact_content(&text_only, Some(carrier), OUTPUT).is_none(),
                "{carrier}"
            );
        }
        let with_image = serde_json::json!([
            { "type": "text", "text": report },
            { "type": "image", "source": { "type": "base64", "media_type": "image/png",
                "data": "iVBORw0KGgoAAAANSUhEUgAA".repeat(2_000) } },
        ])
        .to_string();

        let compacted: serde_json::Value = serde_json::from_str(
            &compact_content(&with_image, Some("Task"), OUTPUT).expect("image removed"),
        )
        .unwrap();

        assert_eq!(compacted[0]["text"], report);
        assert_eq!(compacted[1]["text"], IMAGE_PLACEHOLDER);
    }

    /// The candidate query leaves outputs under the text limit alone, even
    /// with a tiny image; a Bash output it selects for its line count gets
    /// only the line tail.
    #[test]
    fn a_small_bash_output_only_gets_the_line_tail() {
        let image = format!("data:image/png;base64,{}", "A".repeat(400));
        let content = serde_json::json!({ "command": "cat shot", "output": image }).to_string();
        assert!(content.len() <= TEXT_LIMIT);

        assert!(compact_content(&content, Some("Bash"), OUTPUT).is_none());
    }

    #[test]
    fn every_tool_output_is_compacted() {
        let output = serde_json::json!({ "output": huge_log() }).to_string();
        for tool in [Some("Read"), Some("mcp__github__fetch"), None] {
            let compacted = compact_content(&output, tool, OUTPUT).expect("compacted");
            assert!(compacted.contains("bytes removed by storage cleanup"));
        }
    }

    #[test]
    fn tool_arguments_are_never_shortened() {
        let arguments = serde_json::json!({ "command": huge_log() }).to_string();
        let patch = serde_json::json!({ "patch_text": huge_log() }).to_string();

        assert!(compact_content(&arguments, Some("Bash"), ToolRow::Call).is_none());
        assert!(compact_content(&patch, Some("ApplyPatch"), ToolRow::Call).is_none());
        assert!(compact_content(&arguments, Some("Read"), ToolRow::Call).is_none());
    }

    #[test]
    fn a_bash_call_row_output_copy_is_tail_cut_like_the_read_path() {
        let call = serde_json::json!({ "command": "seq", "output": huge_log() }).to_string();
        let expected = truncate_bash_output(&call, BASH_OUTPUT_MAX_LINES).0;
        assert_eq!(
            compact_content(&call, Some("Bash"), ToolRow::Call),
            Some(expected)
        );
    }

    #[test]
    fn is_idempotent() {
        for (content, tool) in [
            (
                serde_json::json!({ "output": huge_log() }).to_string(),
                "Bash",
            ),
            (huge_log(), "Bash"),
            (huge_log(), "Read"),
        ] {
            let once = compact_content(&content, Some(tool), OUTPUT).expect("first pass");
            assert!(
                compact_content(&once, Some(tool), OUTPUT).is_none(),
                "{tool}"
            );
        }
    }
}
