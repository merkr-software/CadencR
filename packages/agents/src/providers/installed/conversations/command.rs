//! The optional `conversations list|read` provider package command.

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::time::Duration;

use serde::Deserialize;

use super::stream::{self, Limits};
use super::support::ConversationSupport;
use super::validate::{self, RequestedDirectories, MAX_CONVERSATIONS};
use crate::adapter::{RuntimeError, SavedConversation, SavedTranscript};
use crate::providers::installed::command_capture::CommandFailure;
use crate::providers::installed::installation::LocalExecutable;
use cadencr_agent_api::history::ImportedMessage;

pub const CONVERSATIONS_FORMAT: &str = "cadencr-conversations-v1";
const LIST_LIMITS: Limits = Limits {
    timeout: Duration::from_secs(30),
    max_bytes: 8 * 1024 * 1024,
};
const READ_LIMITS: Limits = Limits {
    timeout: Duration::from_secs(120),
    max_bytes: 128 * 1024 * 1024,
};

pub(in crate::providers::installed) struct ConversationsCommand<'a> {
    pub(super) executable: &'a LocalExecutable,
    pub(super) listed: &'a ConversationSupport,
}

impl ConversationsCommand<'_> {
    pub(super) async fn list(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        let args = conversations_args("list", directories, None);
        let mut output = Vec::new();
        let mut sink = |part: &[u8]| output.extend_from_slice(part);
        let status = stream::run(self.executable, &args, LIST_LIMITS, &mut sink)
            .await
            .map_err(failed)?;
        if !status.success() {
            return Err(failed(exit_failure(status, &output)));
        }
        let conversations = parse_list(&output, directories).map_err(rejected)?;
        self.listed.remember(&conversations);
        Ok(conversations)
    }

    pub(super) async fn read(
        &self,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        let directory = [cwd.to_path_buf()];
        let args = conversations_args("read", &directory, Some(session_id));
        let mut lines = TranscriptLines::default();
        let mut sink = |part: &[u8]| lines.push(part);
        let status = stream::run(self.executable, &args, READ_LIMITS, &mut sink)
            .await
            .map_err(failed)?;
        if !status.success() {
            return Err(failed(exit_failure(status, &lines.last_line())));
        }
        let Some(messages) = lines.finish().map_err(rejected)? else {
            return Ok(None);
        };
        let conversation = self.describe(cwd, session_id, &messages).await?;
        Ok(Some(SavedTranscript {
            conversation,
            messages,
        }))
    }

    /// The transcript has no title, model or branch: the listing does.
    async fn describe(
        &self,
        cwd: &Path,
        session_id: &str,
        messages: &[ImportedMessage],
    ) -> Result<SavedConversation, RuntimeError> {
        let listed = |rows: &ConversationSupport| {
            let row = rows.listed(session_id);
            row.filter(|row| row.cwd == cwd)
        };
        let mut row = listed(self.listed);
        if row.is_none() {
            self.list(&[cwd.to_path_buf()]).await?;
            row = listed(self.listed);
        }
        let mut row = row.unwrap_or_else(|| SavedConversation::builder(session_id, cwd).build());
        let mut dates = messages.iter().filter_map(|it| it.created_at.as_ref());
        let first = dates.next();
        if let Some(last) = dates.next_back().or(first) {
            // The transcript was read after the listing.
            row.updated_at = Some(last.clone());
        }
        if row.started_at.is_none() {
            row.started_at = first.cloned();
        }
        Ok(row)
    }
}

/// `<action> --format F --cwd <directory>... [--session <id>]`.
pub(in crate::providers::installed) fn conversations_args(
    action: &str,
    directories: &[PathBuf],
    session_id: Option<&str>,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["conversations", action, "--format", CONVERSATIONS_FORMAT]
        .map(OsString::from)
        .into();
    for directory in directories {
        args.push("--cwd".into());
        args.push(directory.into());
    }
    if let Some(session_id) = session_id {
        args.push("--session".into());
        args.push(session_id.into());
    }
    args
}

fn failed(reason: impl std::fmt::Display) -> RuntimeError {
    RuntimeError::new(format!("provider `conversations` command {reason}"))
}

fn rejected(reason: String) -> RuntimeError {
    RuntimeError::new(format!(
        "provider `conversations` output was rejected: {reason}"
    ))
}

/// The package declared the command, so a bare non-zero exit is a failure
/// too, never "not supported".
fn exit_failure(status: ExitStatus, stdout: &[u8]) -> String {
    match CommandFailure::of_exit(status, stdout) {
        CommandFailure::Reported(message) => format!("failed: {message}"),
        CommandFailure::Crashed(status) => format!("crashed ({status})"),
        CommandFailure::Unsupported => format!("failed without a reason ({status})"),
    }
}

#[derive(Deserialize)]
struct WireConversation {
    session_id: String,
    cwd: PathBuf,
    title: Option<String>,
    model: Option<String>,
    branch: Option<String>,
    started_at: Option<String>,
    updated_at: Option<String>,
}

pub(in crate::providers::installed) fn parse_list(
    stdout: &[u8],
    directories: &[PathBuf],
) -> Result<Vec<SavedConversation>, String> {
    let rows: Vec<WireConversation> = serde_json::from_slice(stdout)
        .map_err(|error| format!("not a {CONVERSATIONS_FORMAT} array: {error}"))?;
    if rows.len() > MAX_CONVERSATIONS {
        return Err(format!("more than {MAX_CONVERSATIONS} conversations"));
    }
    let directories = RequestedDirectories::new(directories);
    let mut ids = HashSet::with_capacity(rows.len());
    let mut conversations = Vec::with_capacity(rows.len());
    for (index, row) in rows.into_iter().enumerate() {
        let at = |reason: String| format!("conversation {index}: {reason}");
        validate::session_id(&row.session_id).map_err(at)?;
        if !ids.insert(row.session_id.clone()) {
            return Err(at("duplicate session id".into()));
        }
        let cwd = directories
            .matching(&row.cwd)
            .ok_or_else(|| at("`cwd` is not one of the requested directories".into()))?;
        for (field, value) in [("model", &row.model), ("branch", &row.branch)] {
            if let Some(value) = value {
                validate::name(field, value).map_err(at)?;
            }
        }
        for (field, value) in [
            ("started_at", &row.started_at),
            ("updated_at", &row.updated_at),
        ] {
            if let Some(value) = value {
                validate::date(field, value).map_err(at)?;
            }
        }
        conversations.push(SavedConversation {
            cwd: cwd.to_path_buf(),
            title: validate::title(row.title),
            session_id: row.session_id,
            model: row.model,
            branch: row.branch,
            started_at: row.started_at,
            updated_at: row.updated_at,
        });
    }
    Ok(conversations)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum WireRole {
    User,
    Assistant,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum WireKind {
    Text,
    Thinking,
    ToolUse,
    ToolResult,
}

#[derive(Deserialize)]
struct WireMessage {
    role: WireRole,
    kind: WireKind,
    content: String,
    tool_name: Option<String>,
    tool_use_id: Option<String>,
    model: Option<String>,
    created_at: Option<String>,
}

#[derive(Deserialize)]
struct WireMissing {
    not_found: bool,
}

fn is_missing(line: &[u8]) -> bool {
    serde_json::from_slice::<WireMissing>(line).is_ok_and(|it| it.not_found)
}

/// Whether `stdout` is the whole answer for an unknown conversation.
pub(in crate::providers::installed) fn parse_missing(stdout: &[u8]) -> Result<bool, String> {
    let mut lines = TranscriptLines::default();
    lines.push(stdout);
    lines.finish().map(|messages| messages.is_none())
}

fn parse_message(line: &[u8]) -> Result<ImportedMessage, String> {
    let wire: WireMessage = serde_json::from_slice(line)
        .map_err(|error| format!("not a {CONVERSATIONS_FORMAT} message: {error}"))?;
    if let Some(created_at) = &wire.created_at {
        validate::date("created_at", created_at)?;
    }
    if let Some(model) = &wire.model {
        validate::name("model", model)?;
    }
    let is_tool = matches!(wire.kind, WireKind::ToolUse | WireKind::ToolResult);
    if is_tool && wire.tool_use_id.as_deref().is_none_or(str::is_empty) {
        return Err("a tool message needs a `tool_use_id`".into());
    }
    let (role, message_type) = match (&wire.kind, &wire.role) {
        (WireKind::Text, WireRole::User) => ("user", "text"),
        (WireKind::Text, WireRole::Assistant) => ("assistant", "text"),
        (WireKind::Thinking, WireRole::Assistant) => ("assistant", "thinking"),
        (WireKind::ToolUse, WireRole::Assistant) => ("assistant", "tool_call"),
        (WireKind::ToolResult, _) => ("tool", "tool_result"),
        (WireKind::Thinking | WireKind::ToolUse, WireRole::User) => {
            return Err("`thinking` and `tool_use` belong to the assistant".into());
        }
    };
    if matches!(wire.kind, WireKind::ToolUse) {
        if wire.tool_name.as_deref().is_none_or(str::is_empty) {
            return Err("`tool_use` needs a `tool_name`".into());
        }
        serde_json::from_str::<serde::de::IgnoredAny>(&wire.content)
            .map_err(|error| format!("`tool_use` content is not JSON: {error}"))?;
    }
    Ok(ImportedMessage {
        role: role.into(),
        content: wire.content,
        message_type: message_type.into(),
        tool_name: wire.tool_name.filter(|_| is_tool),
        tool_use_id: wire.tool_use_id.filter(|_| is_tool),
        model: wire.model,
        created_at: wire.created_at,
    })
}

/// Parses a transcript line by line while the command prints it. What a bad
/// line means depends on the exit status, known last: it stops the parsing,
/// not the reading.
#[derive(Default)]
struct TranscriptLines {
    /// The line being received, then the last complete one.
    partial: Vec<u8>,
    last: Vec<u8>,
    count: usize,
    messages: Vec<ImportedMessage>,
    missing: bool,
    error: Option<String>,
}

impl TranscriptLines {
    fn push(&mut self, mut part: &[u8]) {
        while let Some(end) = part.iter().position(|byte| *byte == b'\n') {
            self.partial.extend_from_slice(&part[..end]);
            self.end_line();
            part = &part[end + 1..];
        }
        self.partial.extend_from_slice(part);
    }

    fn end_line(&mut self) {
        let line = std::mem::take(&mut self.partial);
        if line.trim_ascii().is_empty() {
            return;
        }
        self.count += 1;
        if self.error.is_none() {
            let parsed = if self.missing {
                Err("a message follows `not_found`".to_string())
            } else if self.count == 1 && is_missing(&line) {
                self.missing = true;
                Ok(None)
            } else {
                parse_message(&line).map(Some)
            };
            match parsed {
                Ok(message) => self.messages.extend(message),
                Err(reason) => self.error = Some(format!("line {}: {reason}", self.count)),
            }
        }
        self.last = line;
    }

    /// Where a failing command prints its `{"message"}`.
    fn last_line(mut self) -> Vec<u8> {
        self.end_line();
        self.last
    }

    fn finish(mut self) -> Result<Option<Vec<ImportedMessage>>, String> {
        self.end_line();
        match self.error {
            Some(error) => Err(error),
            None => Ok((!self.missing).then_some(self.messages)),
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::providers::installed::test_fixtures::write_script;

    struct Package {
        directory: tempfile::TempDir,
        executable: LocalExecutable,
        listed: ConversationSupport,
    }

    impl Package {
        /// `list` and `read` are shell bodies; `$CWD` is the workspace.
        fn new(list: &str, read: &str) -> Self {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().display();
            let body = format!(
                "#!/bin/sh\nCWD='{root}'\necho \"$*\" >> \"$CWD/calls\"\n\
                 case \"$2\" in\nlist) {list} ;;\nread) {read}\n;;\nesac\n"
            );
            Self {
                executable: LocalExecutable {
                    command: write_script(directory.path(), "provider", &body),
                    args: Vec::new(),
                    env: Default::default(),
                },
                listed: ConversationSupport::default(),
                directory,
            }
        }

        fn command(&self) -> ConversationsCommand<'_> {
            ConversationsCommand {
                executable: &self.executable,
                listed: &self.listed,
            }
        }

        async fn read(&self) -> Result<Option<SavedTranscript>, RuntimeError> {
            self.command().read(self.directory.path(), "-s1").await
        }
    }

    const LIST: &str = r#"printf '[{"session_id":"-s1","cwd":"%s","title":" A\\nb ","model":"m1","branch":"main","updated_at":"2026-12-01T10:00:00Z","new_field":1}]' "$CWD""#;

    #[tokio::test]
    async fn a_listed_conversation_is_read_with_its_metadata() {
        let package = Package::new(
            LIST,
            r#"cat <<'JSON'
{"role":"user","kind":"text","content":"Hi","created_at":"2026-12-01T09:00:00Z"}

{"role":"assistant","kind":"thinking","content":"Hmm","model":"m1"}
{"role":"assistant","kind":"tool_use","content":"{\"path\":\"a\"}","tool_name":"Read","tool_use_id":"t1"}
{"role":"user","kind":"tool_result","content":"hello","tool_use_id":"t1"}
{"role":"assistant","kind":"text","content":"Done","created_at":"2026-12-01T11:00:00Z"}
JSON"#,
        );
        let root = package.directory.path();
        let listed = package.command().list(&[root.into()]).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title.as_deref(), Some("A b"));

        let transcript = package.read().await.unwrap().unwrap();
        let kinds: Vec<_> = transcript
            .messages
            .iter()
            .map(|it| (it.role.as_str(), it.message_type.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                ("user", "text"),
                ("assistant", "thinking"),
                ("assistant", "tool_call"),
                ("tool", "tool_result"),
                ("assistant", "text"),
            ]
        );
        let row = transcript.conversation;
        assert_eq!(row.branch.as_deref(), Some("main"));
        assert_eq!(row.started_at.as_deref(), Some("2026-12-01T09:00:00Z"));
        assert_eq!(row.updated_at.as_deref(), Some("2026-12-01T11:00:00Z"));

        let calls = std::fs::read_to_string(root.join("calls")).unwrap();
        let root = root.display();
        assert_eq!(
            calls.lines().collect::<Vec<_>>(),
            [
                format!("conversations list --format cadencr-conversations-v1 --cwd {root}"),
                format!("conversations read --format cadencr-conversations-v1 --cwd {root} --session -s1"),
            ],
            "the listing is not repeated before each read"
        );
    }

    #[tokio::test]
    async fn missing_and_empty_conversations_are_distinct() {
        let missing = Package::new(LIST, r#"echo '{"not_found":true}'"#);
        assert!(missing.read().await.unwrap().is_none());
        let empty = Package::new(LIST, ":");
        let transcript = empty.read().await.unwrap().unwrap();
        assert!(transcript.messages.is_empty());
        assert_eq!(transcript.conversation.model.as_deref(), Some("m1"));
    }

    #[tokio::test]
    async fn a_transcript_over_the_one_shot_limit_is_whole() {
        let line = r#"{"role":"assistant","kind":"text","content":"0123456789"}"#;
        let package = Package::new(LIST, &format!("yes '{line}' | head -n 60000"));
        let transcript = package.read().await.unwrap().unwrap();
        assert_eq!(transcript.messages.len(), 60_000);
    }

    #[tokio::test]
    async fn failures_and_invalid_transcripts_are_errors() {
        for (read, reason) in [
            (
                r#"echo '{"message":"database is locked"}'; exit 1"#,
                "database is locked",
            ),
            (
                r#"echo '{"role":"user","kind":"text","content":"a"}'; echo '{"message":"half read"}'; exit 1"#,
                "failed: half read",
            ),
            (
                "echo 'unknown command' >&2; exit 1",
                "failed without a reason",
            ),
            ("exit 101", "crashed"),
            ("kill -9 $$", "crashed"),
            (
                "echo Hello",
                "line 1: not a cadencr-conversations-v1 message",
            ),
            (
                r#"echo '{"role":"system","kind":"text","content":""}'"#,
                "line 1",
            ),
            (
                r#"echo '{"role":"user","kind":"image","content":""}'"#,
                "line 1",
            ),
            (
                r#"echo '{"role":"user","kind":"thinking","content":""}'"#,
                "belong to the assistant",
            ),
            (
                r#"echo '{"role":"user","kind":"tool_result","content":""}'"#,
                "tool_use_id",
            ),
            (
                r#"echo '{"role":"assistant","kind":"tool_use","content":"{}","tool_use_id":"t"}'"#,
                "tool_name",
            ),
            (
                r#"echo '{"role":"assistant","kind":"tool_use","content":"ls","tool_name":"B","tool_use_id":"t"}'"#,
                "not JSON",
            ),
            (
                r#"echo '{"role":"user","kind":"text","content":"a","created_at":"today"}'"#,
                "RFC 3339",
            ),
            (
                r#"echo '{"not_found":true}'; echo '{"role":"user","kind":"text","content":"a"}'"#,
                "line 2",
            ),
        ] {
            let error = Package::new(LIST, read).read().await.unwrap_err();
            let error = error.to_string();
            assert!(error.contains(reason), "{read}: {error}");
        }
    }

    #[test]
    fn a_listing_with_one_invalid_row_is_refused() {
        let directories = [PathBuf::from("/work/app")];
        let parse = |rows: &str| parse_list(rows.as_bytes(), &directories);
        assert!(parse("[]").unwrap().is_empty());
        for (rows, reason) in [
            ("{}", "array"),
            (r#"[{"session_id":"a"}]"#, "cwd"),
            (r#"[{"session_id":"a","cwd":"app"}]"#, "requested"),
            (r#"[{"session_id":"a","cwd":"/work/app/sub"}]"#, "requested"),
            (r#"[{"session_id":"","cwd":"/work/app"}]"#, "session id"),
            (
                r#"[{"session_id":"a","cwd":"/work/app"},{"session_id":"a","cwd":"/work/app"}]"#,
                "duplicate",
            ),
            (
                r#"[{"session_id":"a","cwd":"/work/app","updated_at":"1"}]"#,
                "updated_at",
            ),
            (
                r#"[{"session_id":"a","cwd":"/work/app","model":""}]"#,
                "model",
            ),
        ] {
            let error = parse(rows).unwrap_err();
            assert!(error.contains(reason), "{rows}: {error}");
        }
    }
}
