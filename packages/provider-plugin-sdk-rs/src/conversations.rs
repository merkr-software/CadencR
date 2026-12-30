//! Optional import of the conversations the native agent saved on this
//! machine. `conversations list` describes them, `conversations read` prints
//! one transcript.
//!
//! A connector opts in by returning a [`ConversationHistory`] from
//! [`CadencrProvider::conversation_history`]; `host-integration` then declares
//! `conversationHistory: true`, so the host knows it without another command.
//! Neither command may send a prompt or change what the agent saved.

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde::{Deserialize, Serialize};

use super::{report_failure, CadencrProvider, ProviderError};

pub const CONVERSATIONS_FORMAT: &str = "cadencr-conversations-v1";

/// One saved conversation, described without reading its whole transcript.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, bon::Builder)]
pub struct SavedConversation {
    /// The ACP `sessionId` that `session/load` or `session/resume` reopens.
    #[builder(start_fn, into)]
    pub session_id: String,
    /// Absolute folder the conversation ran in.
    #[builder(start_fn, into)]
    pub cwd: PathBuf,
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Git branch the agent recorded.
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// RFC 3339.
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    /// RFC 3339, the last activity.
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SavedMessageRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SavedMessageKind {
    Text,
    Thinking,
    /// `content` is the tool's JSON input; `tool_name` and `tool_use_id` are set.
    ToolUse,
    /// `content` is the output; `tool_use_id` names its call.
    ToolResult,
}

/// One message of a transcript, printed as one JSON line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, bon::Builder)]
pub struct SavedMessage {
    #[builder(start_fn)]
    pub role: SavedMessageRole,
    #[builder(start_fn)]
    pub kind: SavedMessageKind,
    #[builder(start_fn, into)]
    pub content: String,
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_use_id: Option<String>,
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// RFC 3339.
    #[builder(into)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

/// Read access to the conversations the native agent saved.
pub trait ConversationHistory {
    /// Top-level conversations that ran in one of `directories` (exact
    /// paths), without sub-agents.
    fn list(&self, directories: &[PathBuf]) -> Result<Vec<SavedConversation>, ProviderError>;

    /// The messages of one conversation, oldest first. `None` when it does not
    /// exist or ran in another folder.
    fn read(
        &self,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<Vec<SavedMessage>>, ProviderError>;
}

/// `conversations list --format F --cwd <path> [--cwd <path>...]` prints one
/// JSON array. `conversations read --format F --cwd <path> --session <id>`
/// prints one JSON message per line; an unknown conversation prints
/// `{"not_found":true}` and exits 0.
pub(super) fn execute_conversations(
    provider: &impl CadencrProvider,
    args: &[OsString],
) -> Result<ExitCode, ProviderError> {
    let Some(history) = provider.conversation_history() else {
        return Err(ProviderError::new(
            "this provider does not import conversations",
        ));
    };
    let request = Request::parse(args)?;
    let mut stdout = std::io::BufWriter::new(std::io::stdout().lock());
    match request.print(history, &mut stdout) {
        Ok(()) => {
            stdout.flush()?;
            Ok(ExitCode::SUCCESS)
        }
        Err(error) => {
            drop(stdout);
            Ok(report_failure(&error))
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Request {
    List(Vec<PathBuf>),
    Read { cwd: PathBuf, session_id: String },
}

impl Request {
    fn parse(args: &[OsString]) -> Result<Self, ProviderError> {
        let usage = || {
            ProviderError::new(format!(
                "conversations requires `list --format {CONVERSATIONS_FORMAT} --cwd <absolute-path>...` \
                 or `read --format {CONVERSATIONS_FORMAT} --cwd <absolute-path> --session <id>`"
            ))
        };
        let [action, format_flag, format, rest @ ..] = args else {
            return Err(usage());
        };
        if format_flag != "--format" || format != CONVERSATIONS_FORMAT || rest.len() % 2 != 0 {
            return Err(usage());
        }
        let mut directories = Vec::new();
        let mut session_id = None;
        for pair in rest.chunks_exact(2) {
            match pair[0].to_str() {
                Some("--cwd") if Path::new(&pair[1]).is_absolute() => {
                    directories.push(PathBuf::from(&pair[1]));
                }
                Some("--session") if session_id.is_none() => {
                    session_id = Some(pair[1].to_str().ok_or_else(usage)?.to_string());
                }
                _ => return Err(usage()),
            }
        }
        match (action.to_str(), session_id) {
            (Some("list"), None) if !directories.is_empty() => Ok(Self::List(directories)),
            (Some("read"), Some(session_id)) if directories.len() == 1 => Ok(Self::Read {
                cwd: directories.remove(0),
                session_id,
            }),
            _ => Err(usage()),
        }
    }

    fn print(
        &self,
        history: &dyn ConversationHistory,
        out: &mut impl Write,
    ) -> Result<(), ProviderError> {
        match self {
            Self::List(directories) => {
                serde_json::to_writer(&mut *out, &history.list(directories)?)?;
                writeln!(out)?;
            }
            Self::Read { cwd, session_id } => match history.read(cwd, session_id)? {
                Some(messages) => {
                    for message in messages {
                        serde_json::to_writer(&mut *out, &message)?;
                        writeln!(out)?;
                    }
                }
                None => writeln!(out, "{}", serde_json::json!({ "not_found": true }))?,
            },
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture;

    impl ConversationHistory for Fixture {
        fn list(&self, directories: &[PathBuf]) -> Result<Vec<SavedConversation>, ProviderError> {
            Ok(directories
                .iter()
                .map(|cwd| SavedConversation::builder("s1", cwd).title("Hello").build())
                .collect())
        }

        fn read(
            &self,
            _cwd: &Path,
            session_id: &str,
        ) -> Result<Option<Vec<SavedMessage>>, ProviderError> {
            Ok((session_id == "s1").then(|| {
                vec![
                    SavedMessage::builder(SavedMessageRole::User, SavedMessageKind::Text, "hi")
                        .created_at("2026-01-01T00:00:00Z")
                        .build(),
                    SavedMessage::builder(
                        SavedMessageRole::Assistant,
                        SavedMessageKind::ToolUse,
                        "{}",
                    )
                    .tool_name("Bash")
                    .tool_use_id("t1")
                    .build(),
                ]
            }))
        }
    }

    fn parse(args: &[&str]) -> Result<Request, ProviderError> {
        Request::parse(&args.iter().map(OsString::from).collect::<Vec<_>>())
    }

    fn printed(args: &[&str]) -> String {
        let mut out = Vec::new();
        parse(args).unwrap().print(&Fixture, &mut out).unwrap();
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn prints_the_versioned_contract() {
        assert_eq!(
            printed(&[
                "list",
                "--format",
                CONVERSATIONS_FORMAT,
                "--cwd",
                "/a",
                "--cwd",
                "/b"
            ]),
            "[{\"session_id\":\"s1\",\"cwd\":\"/a\",\"title\":\"Hello\"},\
             {\"session_id\":\"s1\",\"cwd\":\"/b\",\"title\":\"Hello\"}]\n"
        );
        let read = |id| {
            printed(&[
                "read",
                "--format",
                CONVERSATIONS_FORMAT,
                "--cwd",
                "/a",
                "--session",
                id,
            ])
        };
        assert_eq!(
            read("s1"),
            "{\"role\":\"user\",\"kind\":\"text\",\"content\":\"hi\",\"created_at\":\"2026-01-01T00:00:00Z\"}\n\
             {\"role\":\"assistant\",\"kind\":\"tool_use\",\"content\":\"{}\",\"tool_name\":\"Bash\",\"tool_use_id\":\"t1\"}\n"
        );
        assert_eq!(read("other"), "{\"not_found\":true}\n");
    }

    #[test]
    fn rejects_malformed_requests() {
        for args in [
            &["list"][..],
            &["list", "--format", "v0", "--cwd", "/a"],
            &["list", "--format", CONVERSATIONS_FORMAT],
            &[
                "list",
                "--format",
                CONVERSATIONS_FORMAT,
                "--cwd",
                "relative",
            ],
            &[
                "list",
                "--format",
                CONVERSATIONS_FORMAT,
                "--cwd",
                "/a",
                "--session",
                "s",
            ],
            &["read", "--format", CONVERSATIONS_FORMAT, "--cwd", "/a"],
            &["delete", "--format", CONVERSATIONS_FORMAT, "--cwd", "/a"],
        ] {
            assert!(parse(args).is_err(), "{args:?}");
        }
    }
}
