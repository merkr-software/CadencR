//! Conversations the host opened and closed without ever prompting them.
//!
//! `agy` saves a conversation as soon as `session/new` answers, so a session
//! the host opened ahead of the first prompt (prewarm) and closed unused would
//! stay in the user's saved conversations as "(untitled)". On its
//! `session/close`, the connector removes it with
//! `agy conversations clean --yes <id>`, which deletes that conversation only
//! (agy 1.5.26: an unknown id fails, and no id at all is refused).

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;
use tokio::time::Instant;

use crate::cli;
use crate::events::{native_data_flags, uuid_segment};

/// The host gives `session/close` 1 s from its request, then stops the
/// connector, which would kill a removal still running. `agy`'s own close and
/// the removal share what is left of that second, less a margin for the reply.
const CLOSE_BUDGET: Duration = Duration::from_millis(900);

/// An unprompted session to remove before the close reply reaches the host.
#[derive(Debug)]
pub(super) struct Discard {
    pub(super) session: String,
    /// When the host's close deadline is near enough that the reply must go.
    deadline: Instant,
}

#[derive(Default)]
pub(super) struct UnpromptedSessions {
    /// Ids (as JSON text) of `session/new` requests `agy` has not answered.
    opening: HashSet<String>,
    /// Sessions opened with `session/new` and not prompted yet.
    fresh: HashSet<String>,
    /// `session/close` request id (as JSON text) → its unprompted session.
    closing: HashMap<String, Discard>,
}

impl UnpromptedSessions {
    pub(super) fn observe_host(&mut self, message: &Value) {
        let id = message.get("id").filter(|id| !id.is_null());
        let session = message.pointer("/params/sessionId").and_then(Value::as_str);
        match (message.get("method").and_then(Value::as_str), id, session) {
            (Some("session/new"), Some(id), _) => {
                self.opening.insert(id.to_string());
            }
            // Any prompt, slash commands included, starts a conversation
            // the user keeps, even when `agy` then rejects it.
            (Some("session/prompt"), _, Some(session)) => {
                self.fresh.remove(session);
            }
            (Some("session/close"), Some(id), Some(session)) if self.fresh.remove(session) => {
                let discard = Discard {
                    session: session.to_owned(),
                    deadline: Instant::now() + CLOSE_BUDGET,
                };
                self.closing.insert(id.to_string(), discard);
            }
            _ => {}
        }
    }

    /// The session to remove before this reply from `agy` reaches the host.
    pub(super) fn observe_agent(&mut self, message: &Value) -> Option<Discard> {
        if message.get("method").is_some() {
            return None;
        }
        let id = message.get("id")?.to_string();
        if self.opening.remove(&id) {
            if let Some(session) = message
                .pointer("/result/sessionId")
                .and_then(Value::as_str)
                .filter(|session| uuid_segment(session))
            {
                self.fresh.insert(session.to_owned());
            }
            return None;
        }
        let discard = self.closing.remove(&id)?;
        // A refused close leaves the conversation open in `agy`.
        message.get("result").is_some().then_some(discard)
    }
}

/// Runs `agy conversations clean` against the data directory of the
/// `agy acp` it serves.
pub(super) struct ConversationCleaner {
    binary: PathBuf,
    /// `None` when the ACP arguments name a data directory a subcommand
    /// cannot be pointed at; nothing is removed then.
    data_flags: Option<[OsString; 2]>,
}

impl ConversationCleaner {
    pub(super) fn new(binary: &Path, acp_args: &[OsString]) -> Self {
        Self {
            binary: binary.to_path_buf(),
            data_flags: native_data_flags(acp_args),
        }
    }

    /// Remove `session` from agy's saved conversations. A failure leaves an
    /// empty conversation behind, so it is reported on the connector's
    /// stderr (the host's log) and the close goes on.
    pub(super) async fn discard(&self, discard: &Discard) {
        let session = &discard.session;
        if let Err(reason) = self.clean(session, discard.deadline).await {
            eprintln!(
                "Antigravity kept the unprompted conversation {session} in its saved conversations: {reason}"
            );
        }
    }

    async fn clean(&self, session: &str, deadline: Instant) -> Result<(), String> {
        // A missing id would make `clean` match on its other filters.
        if !uuid_segment(session) {
            return Err("its id is not a conversation id".to_owned());
        }
        let Some(data_flags) = &self.data_flags else {
            return Err("the ACP data directory arguments were not understood".to_owned());
        };
        let mut command = cli::command(&self.binary);
        command
            .args(data_flags)
            .args(["conversations", "clean", "--yes", session])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        if deadline <= Instant::now() {
            return Err("`agy` answered the close too late to leave time for a removal".to_owned());
        }
        let output = tokio::time::timeout_at(deadline, command.output())
            .await
            .map_err(|_| {
                "`agy conversations clean` outlasted the host's close deadline".to_owned()
            })?
            .map_err(|error| format!("could not run `agy conversations clean`: {error}"))?;
        if output.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!(
            "`agy conversations clean` failed ({}): {}",
            output.status,
            stderr.trim()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SESSION: &str = "45354c25-4257-428d-87a7-155803f582d1";

    fn open(sessions: &mut UnpromptedSessions, id: u64) {
        sessions.observe_host(&json!({"jsonrpc":"2.0","id":id,"method":"session/new"}));
        let answer = json!({"jsonrpc":"2.0","id":id,"result":{"sessionId":SESSION}});
        assert_eq!(reply(sessions, answer), None);
    }

    fn close(sessions: &mut UnpromptedSessions, id: u64) -> Option<String> {
        sessions.observe_host(&json!({
            "jsonrpc":"2.0","id":id,"method":"session/close","params":{"sessionId":SESSION}
        }));
        reply(sessions, json!({"jsonrpc":"2.0","id":id,"result":{}}))
    }

    fn reply(sessions: &mut UnpromptedSessions, message: Value) -> Option<String> {
        sessions
            .observe_agent(&message)
            .map(|discard| discard.session)
    }

    #[test]
    fn a_session_closed_before_any_prompt_is_discarded_once() {
        let mut sessions = UnpromptedSessions::default();
        open(&mut sessions, 1);
        // An agent request reusing the close id is not its reply.
        sessions.observe_host(&json!({
            "jsonrpc":"2.0","id":2,"method":"session/close","params":{"sessionId":SESSION}
        }));
        assert_eq!(
            reply(
                &mut sessions,
                json!({"jsonrpc":"2.0","id":2,"method":"fs/read"})
            ),
            None
        );
        let answer = json!({"jsonrpc":"2.0","id":2,"result":{}});
        assert_eq!(reply(&mut sessions, answer), Some(SESSION.to_owned()));
        assert_eq!(close(&mut sessions, 3), None);
    }

    #[test]
    fn a_prompted_loaded_or_failed_session_is_kept() {
        let mut sessions = UnpromptedSessions::default();
        open(&mut sessions, 1);
        sessions.observe_host(&json!({
            "jsonrpc":"2.0","id":2,"method":"session/prompt","params":{"sessionId":SESSION}
        }));
        assert_eq!(close(&mut sessions, 3), None);

        sessions.observe_host(&json!({
            "jsonrpc":"2.0","id":4,"method":"session/load","params":{"sessionId":SESSION}
        }));
        sessions.observe_agent(&json!({"jsonrpc":"2.0","id":4,"result":{"sessionId":SESSION}}));
        assert_eq!(close(&mut sessions, 5), None);

        sessions.observe_host(&json!({"jsonrpc":"2.0","id":6,"method":"session/new"}));
        sessions.observe_agent(&json!({"jsonrpc":"2.0","id":6,"error":{"code":-32000}}));
        assert_eq!(close(&mut sessions, 7), None);

        sessions.observe_host(&json!({"jsonrpc":"2.0","id":8,"method":"session/new"}));
        sessions.observe_agent(&json!({"jsonrpc":"2.0","id":8,"result":{"sessionId":"../escape"}}));
        sessions.observe_host(&json!({
            "jsonrpc":"2.0","id":9,"method":"session/close","params":{"sessionId":"../escape"}
        }));
        assert_eq!(
            reply(&mut sessions, json!({"jsonrpc":"2.0","id":9,"result":{}})),
            None
        );
    }

    #[test]
    fn a_refused_close_keeps_the_conversation() {
        let mut sessions = UnpromptedSessions::default();
        open(&mut sessions, 1);
        sessions.observe_host(&json!({
            "jsonrpc":"2.0","id":2,"method":"session/close","params":{"sessionId":SESSION}
        }));
        let refusal = json!({"jsonrpc":"2.0","id":2,"error":{"code":-32603}});
        assert_eq!(reply(&mut sessions, refusal), None);
    }

    #[tokio::test]
    async fn the_cleaner_refuses_an_id_that_is_not_a_conversation_id() {
        let cleaner = ConversationCleaner::new(Path::new("/nonexistent/agy"), &[]);
        let later = Instant::now() + CLOSE_BUDGET;
        let error = cleaner.clean("", later).await.unwrap_err();
        assert!(error.contains("not a conversation id"), "{error}");
        let cleaner = ConversationCleaner::new(
            Path::new("/nonexistent/agy"),
            &[OsString::from("--app_data_dir=/elsewhere")],
        );
        let error = cleaner.clean(SESSION, later).await.unwrap_err();
        assert!(error.contains("data directory"), "{error}");
        let cleaner = ConversationCleaner::new(
            Path::new("/nonexistent/agy"),
            &[OsString::from("--app_data_dir=antigravity-cli")],
        );
        let error = cleaner.clean(SESSION, Instant::now()).await.unwrap_err();
        assert!(error.contains("too late"), "{error}");
    }
}
