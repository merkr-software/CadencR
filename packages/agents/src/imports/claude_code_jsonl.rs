//! Parser for Claude Code's on-disk conversation history.
//!
//! Claude Code stores each session as a single JSONL file under
//! `<config-dir>/projects/<encoded-cwd>/<session-uuid>.jsonl`, the config dir
//! being the profile's (`claude_code::config_dir`). The encoded
//! directory name is the absolute project path with `/` replaced by `-`
//! (so `/Users/foo/bar` → `-Users-foo-bar`). Each line is a JSON event;
//! the relevant types are `user`, `assistant`, `ai-title`, plus several
//! types we deliberately ignore (`queue-operation`, `attachment`,
//! `last-prompt`).
//!
//! [`parse_session_file`] reads a whole transcript, [`summary`] only what a
//! list row needs.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::block_extract::{extract_assistant_messages, extract_user_messages};
use super::types::{is_naming_request, ImportedMessage};
use crate::adapter::{SavedConversation, SavedTranscript};

mod history;
mod summary;

pub use history::ClaudeCodeHistory;

/// Encode a filesystem path the way Claude Code does for its
/// `~/.claude/projects/<encoded>/` directory: every character that is not an
/// ASCII letter or digit becomes `-` (counted in UTF-16 units, as JavaScript
/// does). A name longer than 200 characters keeps its first 200, followed by
/// `-` and a hash of the whole path (`JD` in Claude Code 2.1.x).
///
/// Matching Claude Code exactly matters: this encoded dir is how we locate a
/// session's transcript for branching (rewind/fork context trim) and for
/// import. Replacing only `/` silently misses the `.` in paths like
/// `~/.cadencr/worktrees/...` — i.e. *every* Cadencr worktree — so the
/// transcript was never found and rewind/fork fell back to resuming the full,
/// un-trimmed history.
pub fn encode_project_path(path: &Path) -> String {
    const MAX_NAME: usize = 200;
    let text = path.to_string_lossy();
    let encoded: String = text
        .encode_utf16()
        .map(|unit| match char::from_u32(u32::from(unit)) {
            Some(ch) if ch.is_ascii_alphanumeric() => ch,
            _ => '-',
        })
        .collect();
    if encoded.len() <= MAX_NAME {
        return encoded;
    }
    format!(
        "{}-{}",
        &encoded[..MAX_NAME],
        base36(path_hash(&text).unsigned_abs())
    )
}

/// Claude Code's `hre`: Java's string hash over UTF-16 units, in i32.
fn path_hash(text: &str) -> i32 {
    text.encode_utf16().fold(0i32, |hash, unit| {
        hash.wrapping_shl(5)
            .wrapping_sub(hash)
            .wrapping_add(i32::from(unit))
    })
}

fn base36(mut value: u32) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut digits = Vec::new();
    loop {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
        if value == 0 {
            break;
        }
    }
    digits.reverse();
    String::from_utf8(digits).expect("base36 digits are ASCII")
}

/// Scan all `*.jsonl` files directly under the given dir. Subdirectories
/// (e.g. `subagents/`) are skipped: those are nested agent transcripts that
/// don't represent the top-level user-facing session. Returns `Ok(vec![])`
/// if the directory doesn't exist — an empty list is a normal state.
pub fn list_session_files(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push(path);
        }
    }
    Ok(out)
}

/// What the lines of a transcript say of the conversation, whichever of them
/// were read.
#[derive(Default)]
struct Facts {
    /// The last title each kind gives: the user's own wins over Claude's.
    custom_title: Option<String>,
    ai_title: Option<String>,
    first_user_text: Option<String>,
    /// The folder it started in; later lines follow the agent's `cd`.
    cwd: Option<String>,
    branch: Option<String>,
    first_timestamp: Option<String>,
    last_timestamp: Option<String>,
    /// The transcript of an agent this conversation's agent started.
    is_sidechain: bool,
}

impl Facts {
    /// Note what `line` says and return its messages.
    fn read(&mut self, line: &Value) -> Vec<ImportedMessage> {
        let text = |key: &str| line.get(key).and_then(Value::as_str).map(String::from);
        let timestamp = text("timestamp");
        if let Some(timestamp) = &timestamp {
            self.first_timestamp
                .get_or_insert_with(|| timestamp.clone());
            self.last_timestamp = Some(timestamp.clone());
        }
        if self.cwd.is_none() {
            self.cwd = text("cwd");
        }
        if self.branch.is_none() {
            self.branch = text("gitBranch").filter(|branch| !branch.is_empty());
        }
        self.is_sidechain |= line.get("isSidechain").and_then(Value::as_bool) == Some(true);
        let mut messages = Vec::new();
        match line.get("type").and_then(Value::as_str) {
            Some("custom-title") => self.custom_title = text("customTitle"),
            Some("ai-title") => self.ai_title = text("aiTitle"),
            Some("user") => extract_user_messages(
                line,
                timestamp.as_deref(),
                &mut messages,
                &mut self.first_user_text,
            ),
            Some("assistant") => {
                extract_assistant_messages(line, timestamp.as_deref(), &mut messages);
            }
            _ => {}
        }
        messages
    }

    /// `None` for a conversation the user did not start.
    fn conversation(self, session_id: &str, cwd: &Path) -> Option<SavedConversation> {
        let naming = self
            .first_user_text
            .as_deref()
            .is_some_and(is_naming_request);
        if self.is_sidechain || naming {
            return None;
        }
        let blank = |title: &String| !title.trim().is_empty();
        let title = self
            .custom_title
            .filter(blank)
            .or(self.ai_title.filter(blank))
            .or(self.first_user_text);
        Some(
            SavedConversation::builder(session_id, cwd)
                .maybe_title(title)
                .maybe_branch(self.branch)
                .maybe_started_at(self.first_timestamp.clone())
                .maybe_updated_at(self.last_timestamp.or(self.first_timestamp))
                .build(),
        )
    }
}

fn session_id_of(path: &Path) -> &str {
    path.file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("unknown")
}

/// Every conversation run in `cwd` and saved under its encoded name. A malformed
/// line is logged and skipped: a truncated tail never fails the whole session.
/// `None` for one without a message, or that the user did not start.
fn parse_session_file(path: &Path, cwd: &Path) -> std::io::Result<Option<SavedTranscript>> {
    let raw = std::fs::read(path)?;
    let mut facts = Facts::default();
    let mut messages = Vec::new();
    for (line_no, line) in raw.split(|byte| *byte == b'\n').enumerate() {
        let line = line.trim_ascii();
        if line.is_empty() {
            continue;
        }
        match serde_json::from_slice(line) {
            Ok(value) => messages.extend(facts.read(&value)),
            Err(error) => tracing::warn!(
                file = %path.display(),
                line = line_no + 1,
                %error,
                "skipping malformed JSONL line"
            ),
        }
    }
    if messages.is_empty() || !belongs_to(facts.cwd.as_deref(), cwd) {
        return Ok(None);
    }
    let conversation = facts.conversation(session_id_of(path), cwd);
    Ok(conversation.map(|mut conversation| {
        conversation.model = messages.iter().find_map(|message| message.model.clone());
        SavedTranscript {
            conversation,
            messages,
        }
    }))
}

/// Whether the transcript, found in the folder of `directory`, ran there. Two
/// paths can share an encoded name (`/a/b-c` and `/a/b/c`). A folder that was
/// renamed since keeps its old path inside its transcripts: those stay its own.
fn belongs_to(recorded: Option<&str>, directory: &Path) -> bool {
    let Some(recorded) = recorded.map(Path::new) else {
        return true;
    };
    encode_project_path(recorded) != encode_project_path(directory)
        || crate::shared::path_rebase::same_folder(recorded, directory)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn encode_project_path_replaces_every_non_alphanumeric() {
        // Slashes AND spaces collapse to '-' (Claude Code's rule).
        let p = Path::new("/Users/foo/bar baz/proj");
        assert_eq!(encode_project_path(p), "-Users-foo-bar-baz-proj");
    }

    #[test]
    fn encode_project_path_collapses_dot_dirs() {
        // Regression: `~/.cadencr/...` must encode the dot as '-' (so the
        // leading `/.cadencr` becomes `--cadencr`), matching the on-disk dir
        // Claude Code actually writes — otherwise branching can't find the
        // transcript.
        let p = Path::new("/Users/rle/.cadencr/worktrees/cadencr/feature-x-5d03");
        assert_eq!(
            encode_project_path(p),
            "-Users-rle--cadencr-worktrees-cadencr-feature-x-5d03"
        );
    }

    #[test]
    fn encode_project_path_shortens_long_names_like_claude_code() {
        // Claude Code 2.1.322 keeps the first 200 characters of the encoded
        // name and appends `-` plus base 36 of the absolute Java string hash
        // of the path (checked against its own memory path).
        let p = Path::new(
            "/home/dev/projects/monorepo/packages/applications/web-frontend/src/features/very-long-folder-name-to-exceed-two-hundred-characters/nested/deeper/still-deeper/and-even-deeper-than-that/final-folder-name-xxxxxxxxxx",
        );
        assert_eq!(
            encode_project_path(p),
            "-home-dev-projects-monorepo-packages-applications-web-frontend-src-features-very-long-folder-name-to-exceed-two-hundred-characters-nested-deeper-still-deeper-and-even-deeper-than-that-final-folder-nam-sxp7ho"
        );
    }

    #[test]
    fn encode_project_path_counts_utf16_units() {
        // JavaScript sees an emoji as two UTF-16 units, so two dashes.
        assert_eq!(encode_project_path(Path::new("/a/é😀")), "-a----");
    }

    #[test]
    fn encode_project_path_handles_root_only() {
        assert_eq!(encode_project_path(Path::new("/")), "-");
    }

    fn write_jsonl(lines: &[&str]) -> tempfile::NamedTempFile {
        let mut file = tempfile::Builder::new()
            .suffix(".jsonl")
            .tempfile()
            .unwrap();
        for line in lines {
            writeln!(file, "{line}").unwrap();
        }
        file.flush().unwrap();
        file
    }

    fn parse(file: &tempfile::NamedTempFile) -> Option<SavedTranscript> {
        parse_session_file(file.path(), Path::new("/repo")).unwrap()
    }

    #[test]
    fn parse_session_file_returns_none_for_zero_messages() {
        let file = write_jsonl(&[
            r#"{"type":"attachment","payload":{}}"#,
            r#"{"type":"ai-title","aiTitle":"x","sessionId":"s"}"#,
        ]);
        let result = parse(&file);
        assert!(result.is_none());
    }

    #[test]
    fn parse_session_file_picks_ai_title_over_first_user_message() {
        let file = write_jsonl(&[
            r#"{"type":"user","message":{"role":"user","content":"hello there"},"timestamp":"2026-05-27T19:56:38.828Z"}"#,
            r#"{"type":"ai-title","aiTitle":"Real title"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","model":"claude","content":[{"type":"text","text":"hi"}]}}"#,
        ]);
        let conv = parse(&file).unwrap();
        assert_eq!(conv.conversation.title.as_deref(), Some("Real title"));
        assert_eq!(conv.conversation.model.as_deref(), Some("claude"));
        assert_eq!(conv.messages.len(), 2);
        assert!(conv.conversation.updated_at.is_some());
    }

    #[test]
    fn parse_session_file_falls_back_to_first_user_text() {
        let file = write_jsonl(&[
            r#"{"type":"user","message":{"role":"user","content":"my first question"}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","model":"claude","content":[{"type":"text","text":"hi"}]}}"#,
        ]);
        let conv = parse(&file).unwrap();
        assert_eq!(
            conv.conversation.title.as_deref(),
            Some("my first question")
        );
    }

    #[test]
    fn parse_session_file_extracts_tool_use_and_tool_result() {
        let file = write_jsonl(&[
            r#"{"type":"user","message":{"role":"user","content":"go"}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","model":"claude-opus","content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"cmd":"ls"}}]}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"file1\nfile2"}]}}"#,
        ]);
        let conv = parse(&file).unwrap();
        assert_eq!(conv.messages.len(), 3);
        assert_eq!(conv.messages[1].message_type, "tool_call");
        assert_eq!(conv.messages[1].tool_name.as_deref(), Some("Bash"));
        assert_eq!(conv.messages[1].tool_use_id.as_deref(), Some("tu1"));
        assert_eq!(conv.messages[1].model.as_deref(), Some("claude-opus"));
        assert_eq!(conv.messages[2].message_type, "tool_result");
        assert_eq!(conv.messages[2].role, "tool");
        assert_eq!(conv.messages[2].tool_use_id.as_deref(), Some("tu1"));
    }

    #[test]
    fn parse_session_file_tolerates_malformed_lines() {
        let file = write_jsonl(&[
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
            r#"this is not json"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"yo"}]}}"#,
        ]);
        let conv = parse(&file).unwrap();
        assert_eq!(conv.messages.len(), 2);
    }

    #[test]
    fn parse_session_file_marks_tool_errors() {
        let file = write_jsonl(&[
            r#"{"type":"user","message":{"role":"user","content":"go"}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","is_error":true,"content":"boom"}]}}"#,
        ]);
        let conv = parse(&file).unwrap();
        assert_eq!(conv.messages[1].message_type, "tool_error");
    }

    #[test]
    fn only_what_the_user_typed_is_a_message_or_a_title() {
        let file = write_jsonl(&[
            r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"a skill"}}"#,
            r#"{"type":"user","message":{"role":"user","content":"<command-name>/model</command-name>"}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"look at this"},{"type":"image"}]}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#,
        ]);
        let conv = parse(&file).unwrap();
        assert_eq!(conv.conversation.title.as_deref(), Some("look at this"));
        assert_eq!(conv.messages.len(), 2);
    }

    #[test]
    fn a_transcript_of_another_folder_with_the_same_encoded_name_is_not_read() {
        let line = |cwd: &str| {
            format!(r#"{{"type":"user","cwd":"{cwd}","message":{{"role":"user","content":"hi"}}}}"#)
        };
        let ran_in = |recorded: &str, directory: &str| {
            let file = write_jsonl(&[&line(recorded)]);
            parse_session_file(file.path(), Path::new(directory))
                .unwrap()
                .is_some()
        };
        assert!(ran_in("/a/b-c", "/a/b-c"));
        assert!(!ran_in("/a/b/c", "/a/b-c"));
        assert!(ran_in("/a/old-name", "/a/new-name"), "renamed since");
    }

    #[test]
    fn list_session_files_returns_empty_when_missing() {
        let result = list_session_files(Path::new("/nonexistent/path/xyz")).unwrap();
        assert!(result.is_empty());
    }

    #[test]
    fn list_session_files_skips_non_jsonl_and_dirs() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.jsonl"), "").unwrap();
        std::fs::write(dir.path().join("b.txt"), "").unwrap();
        std::fs::create_dir(dir.path().join("subagents")).unwrap();
        let result = list_session_files(dir.path()).unwrap();
        assert_eq!(result.len(), 1);
        assert!(result[0]
            .file_name()
            .unwrap()
            .to_string_lossy()
            .ends_with(".jsonl"));
    }
}
