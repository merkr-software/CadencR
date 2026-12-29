//! The standard ACP fallback: `session/list`, then the transcript an agent
//! replays on `session/load`.
//!
//! Each operation runs its own connector process, stopped whatever happens.
//! It never sends a prompt and never creates a session. A loaded session is
//! only read: what the agent asks meanwhile is refused.

use std::collections::HashSet;
use std::ffi::OsString;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use agent_client_protocol::schema::v1::{
    ClientCapabilities, CloseSessionRequest, InitializeRequest, ListSessionsRequest,
    ListSessionsResponse, LoadSessionRequest,
};
use agent_client_protocol::schema::ProtocolVersion;
use serde_json::Value;

use super::support::ConversationSupport;
use super::validate::{self, RequestedDirectories, MAX_CONVERSATIONS};
use crate::acp::incoming::AcpNotification;
use crate::acp::runtime::{session_replay, AcpReplay};
use crate::acp::{AcpClient, AcpClientInfo, AcpError, AcpEvent, AcpSpawnOptions, AcpStderrPolicy};
use crate::adapter::{RuntimeError, SavedConversation, SavedTranscript};
use crate::providers::installed::hooks::InstalledAcpHooks;
use crate::providers::installed::installation::LocalExecutable;
use crate::providers::installed::provider_command::prepare_provider_command;
use crate::shared::cli_stderr::secret_values;
use crate::shared::discard::cleanup;

const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const LIST_TIMEOUT: Duration = Duration::from_secs(60);
const READ_TIMEOUT: Duration = Duration::from_secs(120);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(1);
/// The connection closes just before the exit that closed it is known.
const EXIT_GRACE: Duration = Duration::from_millis(500);
/// The replay precedes the `session/load` response; this covers an agent
/// whose last updates trail it.
const REPLAY_QUIET: Duration = Duration::from_millis(300);
const MAX_REPLAY_BYTES: usize = 128 * 1024 * 1024;
const MAX_PAGES: usize = 1_000;
const RESOURCE_NOT_FOUND: i64 = -32002;
const METHOD_NOT_FOUND: i64 = -32601;

pub(in crate::providers::installed) struct AcpHistory<'a> {
    pub(super) provider_id: &'a str,
    pub(super) executable: &'a LocalExecutable,
    pub(super) exclude_launcher_ports: bool,
    pub(super) subagent_tool_names: &'a [String],
    pub(super) support: &'a ConversationSupport,
}

struct Connection {
    client: AcpClient,
    reads_history: bool,
    closes_sessions: bool,
}

impl AcpHistory<'_> {
    pub(super) async fn is_supported(&self) -> Result<bool, RuntimeError> {
        let probe = || async {
            let home = home();
            let connection = bounded("probe", PROBE_TIMEOUT, self.connect(&home)).await?;
            connection.client.shutdown().await;
            Ok(connection.reads_history)
        };
        self.support.get_or_probe(probe).await
    }

    pub(super) async fn list(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        let connection = self.connect_reader(&home()).await?;
        let listing = list_sessions(&connection.client, directories);
        let listed = bounded("session/list", LIST_TIMEOUT, listing).await;
        connection.client.shutdown().await;
        listed
    }

    pub(super) async fn read(
        &self,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        let home = home();
        let launch_dir = if cwd.is_dir() { cwd } else { &home };
        let connection = self.connect_reader(launch_dir).await?;
        let reading = self.read_session(&connection, cwd, session_id);
        let read = bounded("session/load", READ_TIMEOUT, reading).await;
        connection.client.shutdown().await;
        read
    }

    async fn read_session(
        &self,
        connection: &Connection,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        let client = &connection.client;
        // The transcript carries no title, and an agent may load in any
        // folder a conversation that ran in another one.
        let listed = list_sessions(client, &[cwd.to_path_buf()]).await?;
        let Some(conversation) = listed.into_iter().find(|it| it.session_id == session_id) else {
            return Ok(None);
        };
        let hooks = InstalledAcpHooks::builder()
            .model_config_id(String::new())
            .subagent_tool_names(self.subagent_tool_names.to_vec())
            .build();
        let replay = session_replay(Arc::new(hooks));
        let replayed = load_session(client, cwd, session_id, replay).await;
        if connection.closes_sessions {
            client.begin_close();
            let close = CloseSessionRequest::new(session_id.to_string());
            cleanup(
                client.send_request_typed(close, CLOSE_TIMEOUT).await,
                "close a session read for import",
            );
        }
        let messages = replayed?.map(AcpReplay::finish);
        Ok(messages.map(|messages| SavedTranscript {
            conversation,
            messages,
        }))
    }

    async fn connect_reader(&self, cwd: &Path) -> Result<Connection, RuntimeError> {
        let connection = bounded("connection", PROBE_TIMEOUT, self.connect(cwd)).await?;
        if connection.reads_history {
            return Ok(connection);
        }
        connection.client.shutdown().await;
        Err(RuntimeError::new(
            "this agent cannot list and load its saved conversations",
        ))
    }

    async fn connect(&self, cwd: &Path) -> Result<Connection, RuntimeError> {
        let args = ["run", "--protocol", "acp-v1"].map(OsString::from);
        let prepared = prepare_provider_command(self.executable, &args, cwd, None, None)
            .await
            .map_err(|error| failed("connection", error))?;
        let options = AcpSpawnOptions::builder()
            .command(prepared.command)
            .client_info(AcpClientInfo::default())
            .stderr_policy(AcpStderrPolicy::Redacted {
                provider: self.provider_id.to_string(),
                secrets: secret_values(self.executable.env.values().map(String::as_str)),
            })
            .process_tree_policy(prepared.process_tree_policy)
            .exclude_launcher_ports(self.exclude_launcher_ports)
            .build();
        let client = AcpClient::spawn(options)
            .await
            .map_err(|error| failed("connection", error))?;
        // No file system nor terminal: nothing here acts on the user's folder.
        let request = InitializeRequest::new(ProtocolVersion::V1)
            .client_capabilities(ClientCapabilities::new());
        let agent = match client.send_request_typed(request, PROBE_TIMEOUT).await {
            Ok(agent) => agent,
            Err(error) => {
                let reason = failure_reason(&client, &error).await;
                client.shutdown().await;
                return Err(failed("initialize", reason));
            }
        };
        let capabilities = agent.agent_capabilities;
        let sessions = capabilities.session_capabilities;
        Ok(Connection {
            client,
            reads_history: agent.protocol_version == ProtocolVersion::V1
                && capabilities.load_session
                && sessions.list.is_some(),
            closes_sessions: sessions.close.is_some(),
        })
    }
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(std::env::temp_dir)
}

fn failed(step: &str, reason: impl std::fmt::Display) -> RuntimeError {
    RuntimeError::new(format!(
        "reading the agent's saved conversations over ACP failed ({step}): {reason}"
    ))
}

/// What an agent that exited said last (credentials masked) tells the user
/// more than the request its exit failed.
async fn failure_reason(client: &AcpClient, error: &AcpError) -> String {
    match client.wait_for_exit(EXIT_GRACE).await {
        Some(exit) => client.describe_exit(exit).await,
        None => error.to_string(),
    }
}

async fn bounded<T>(
    step: &str,
    timeout: Duration,
    work: impl Future<Output = Result<T, RuntimeError>>,
) -> Result<T, RuntimeError> {
    tokio::time::timeout(timeout, work)
        .await
        .unwrap_or_else(|_| {
            let seconds = timeout.as_secs();
            Err(failed(step, format!("timed out after {seconds} seconds")))
        })
}

async fn list_sessions(
    client: &AcpClient,
    directories: &[PathBuf],
) -> Result<Vec<SavedConversation>, RuntimeError> {
    let error = |reason: &str| failed("session/list", reason);
    let requested = RequestedDirectories::new(directories);
    let mut ids = HashSet::new();
    let mut conversations = Vec::new();
    for directory in directories {
        let mut cursor: Option<String> = None;
        let mut cursors = HashSet::new();
        loop {
            let page = list_page(client, directory, cursor.take()).await?;
            for session in page.sessions {
                // An agent may ignore the filter.
                let Some(cwd) = requested.matching(&session.cwd) else {
                    continue;
                };
                let id = session.session_id.to_string();
                validate::session_id(&id).map_err(|reason| error(&reason))?;
                if !ids.insert(id.clone()) {
                    continue;
                }
                let dated = |date: &String| validate::date("updatedAt", date).is_ok();
                conversations.push(
                    SavedConversation::builder(id, cwd)
                        .maybe_title(validate::title(session.title))
                        .maybe_updated_at(session.updated_at.filter(dated))
                        .build(),
                );
            }
            if conversations.len() > MAX_CONVERSATIONS {
                return Err(error("too many conversations"));
            }
            let Some(next) = page.next_cursor.filter(|next| !next.is_empty()) else {
                break;
            };
            if cursors.len() >= MAX_PAGES || !cursors.insert(next.clone()) {
                return Err(error("the pages never end"));
            }
            cursor = Some(next);
        }
    }
    Ok(conversations)
}

async fn list_page(
    client: &AcpClient,
    directory: &Path,
    cursor: Option<String>,
) -> Result<ListSessionsResponse, RuntimeError> {
    let error = |reason: String| failed("session/list", reason);
    let request = ListSessionsRequest::new()
        .cwd(directory.to_path_buf())
        .cursor(cursor);
    let params = serde_json::to_value(request).map_err(|it| error(it.to_string()))?;
    let page = client
        .request_with_timeout("session/list", params, LIST_TIMEOUT)
        .await
        .map_err(|it| error(it.to_string()))?;
    // The schema type reads anything else as an empty page.
    if !page.get("sessions").is_some_and(Value::is_array) {
        return Err(error("the response has no `sessions` array".into()));
    }
    serde_json::from_value(page).map_err(|it| error(it.to_string()))
}

/// `None` when the agent no longer has the session.
async fn load_session(
    client: &AcpClient,
    cwd: &Path,
    session_id: &str,
    mut replay: Box<dyn AcpReplay>,
) -> Result<Option<Box<dyn AcpReplay>>, RuntimeError> {
    let mut events = client.subscribe_reliable();
    let request = LoadSessionRequest::new(session_id.to_string(), cwd);
    let load = client.send_request_typed(request, READ_TIMEOUT);
    tokio::pin!(load);
    let loaded = loop {
        tokio::select! {
            biased;
            Some(event) = events.recv() => {
                collect(client, session_id, event, replay.as_mut()).await?;
            }
            loaded = &mut load => break loaded,
        }
    };
    match loaded {
        Ok(_) => {}
        Err(AcpError::Rpc { code, .. }) if code == RESOURCE_NOT_FOUND => return Ok(None),
        Err(error) => {
            let reason = failure_reason(client, &error).await;
            return Err(failed("session/load", reason));
        }
    }
    let mut quiet_at = tokio::time::Instant::now() + REPLAY_QUIET;
    while let Ok(Some(event)) = tokio::time::timeout_at(quiet_at, events.recv()).await {
        if collect(client, session_id, event, replay.as_mut()).await? {
            quiet_at = tokio::time::Instant::now() + REPLAY_QUIET;
        }
    }
    Ok(Some(replay))
}

/// Whether `event` added to the transcript.
async fn collect(
    client: &AcpClient,
    session_id: &str,
    event: AcpEvent,
    replay: &mut dyn AcpReplay,
) -> Result<bool, RuntimeError> {
    match event {
        AcpEvent::Notification(AcpNotification::SessionUpdate { raw }) => {
            if raw.get("sessionId").and_then(Value::as_str) != Some(session_id) {
                return Ok(false);
            }
            let added = replay.push(&raw);
            if replay.retained_bytes() > MAX_REPLAY_BYTES {
                let limit = MAX_REPLAY_BYTES / (1024 * 1024);
                let reason = format!("the transcript is larger than {limit} MiB");
                return Err(failed("session/load", reason));
            }
            Ok(added)
        }
        AcpEvent::ServerRequest(request) => {
            let id = request.id().clone();
            let refusal = "not available while a saved conversation is read";
            client
                .reject_server_request(id, METHOD_NOT_FOUND, refusal)
                .await
                .map_err(|error| failed("session/load", error))?;
            Ok(false)
        }
        AcpEvent::TransportError { message } => Err(failed("session/load", message)),
        // An exit fails the pending request, which says why.
        AcpEvent::ProcessExited { .. }
        | AcpEvent::Notification(AcpNotification::Extension { .. })
        | AcpEvent::EventBarrier(_) => Ok(false),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::shared::test_processes::wait_until_gone;

    struct Agent {
        workspace: tempfile::TempDir,
        executable: LocalExecutable,
        support: ConversationSupport,
    }

    impl Agent {
        fn new(flags: &[&str]) -> Self {
            let workspace = tempfile::tempdir().unwrap();
            let root = workspace.path().to_string_lossy().into_owned();
            let (log, pids) = (format!("{root}/log"), format!("{root}/pids"));
            let named = ["--workspace", &root, "--log", &log, "--pids", &pids];
            let args = named.iter().chain(flags).map(ToString::to_string).collect();
            Self {
                executable: LocalExecutable {
                    command: Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("../service/tests/fixtures/fake_acp_history_agent.py"),
                    args,
                    env: Default::default(),
                },
                support: ConversationSupport::default(),
                workspace,
            }
        }

        fn history(&self) -> AcpHistory<'_> {
            AcpHistory {
                provider_id: "history-fixture",
                executable: &self.executable,
                exclude_launcher_ports: false,
                subagent_tool_names: &[],
                support: &self.support,
            }
        }

        fn cwd(&self) -> PathBuf {
            self.workspace.path().to_path_buf()
        }

        fn lines(&self, name: &str) -> Vec<String> {
            let text = std::fs::read_to_string(self.workspace.path().join(name)).unwrap();
            text.lines().map(ToOwned::to_owned).collect()
        }

        /// How many processes the agent started; every one of them is gone.
        async fn ended_processes(&self) -> usize {
            let pids = self.lines("pids");
            for pid in &pids {
                let gone = wait_until_gone(pid.parse().unwrap(), Duration::from_secs(5)).await;
                assert!(gone, "process {pid} was left behind");
            }
            pids.len()
        }
    }

    #[tokio::test]
    async fn support_is_probed_once_without_touching_a_session() {
        for (flags, supported) in [(&[][..], true), (&["--no-list"][..], false)] {
            let agent = Agent::new(flags);
            for _ in 0..2 {
                assert_eq!(agent.history().is_supported().await.unwrap(), supported);
            }
            assert_eq!(agent.lines("log"), ["initialize"]);
            assert_eq!(agent.ended_processes().await, 2);
        }
    }

    #[tokio::test]
    async fn a_failed_probe_is_an_error_and_is_tried_again() {
        let mut agent = Agent::new(&["--exit-on-start"]);
        let error = agent.history().is_supported().await.unwrap_err();
        assert!(error.to_string().contains("no config found"), "{error}");
        agent.executable.args.pop();
        assert!(agent.history().is_supported().await.unwrap());
        agent.ended_processes().await;
    }

    #[tokio::test]
    async fn every_page_is_listed_for_the_requested_folder_only() {
        let agent = Agent::new(&[]);
        let listed = agent.history().list(&[agent.cwd()]).await.unwrap();
        let ids: Vec<_> = listed.iter().map(|it| it.session_id.as_str()).collect();
        assert_eq!(ids, ["session-1", "session-2", "session-3"]);
        assert_eq!(listed[0].title.as_deref(), Some("Title of session-1"));
        assert_eq!(
            listed[0].updated_at.as_deref(),
            Some("2026-12-01T10:00:00Z")
        );
        assert_eq!(listed[2].updated_at, None, "an unreadable date is no date");
        assert_eq!(
            agent.lines("log"),
            ["initialize", "session/list", "session/list"]
        );
        agent.ended_processes().await;
    }

    #[tokio::test]
    async fn a_loaded_replay_becomes_the_transcript() {
        let agent = Agent::new(&[]);
        let read = agent.history().read(&agent.cwd(), "session-2").await;
        let transcript = read.unwrap().unwrap();
        assert_eq!(transcript.conversation.session_id, "session-2");
        let messages: Vec<_> = transcript
            .messages
            .iter()
            .map(|it| (it.message_type.as_str(), it.content.as_str()))
            .collect();
        assert_eq!(messages[0], ("text", "Fix the bug"));
        assert_eq!(messages[1], ("thinking", "Reading first."));
        assert_eq!(messages[2].0, "tool_call");
        assert!(messages[2].1.contains("a.txt"), "{}", messages[2].1);
        assert_eq!(messages[3].0, "tool_result");
        assert!(messages[3].1.contains("hello"), "{}", messages[3].1);
        assert_eq!(messages[4], ("text", "Done."));
        assert_eq!(messages.len(), 5);
        assert!(transcript.messages.iter().all(|it| it.created_at.is_none()));

        let log = agent.lines("log");
        assert!(log.contains(&"answer -32601".into()), "{log:?}");
        assert_eq!(log.last().unwrap(), "session/close");
        assert!(!log
            .iter()
            .any(|it| it == "session/prompt" || it == "session/new"));
        agent.ended_processes().await;
    }

    #[tokio::test]
    async fn an_unknown_conversation_is_missing_and_never_loaded() {
        let agent = Agent::new(&[]);
        for id in ["unknown", "elsewhere"] {
            let read = agent.history().read(&agent.cwd(), id).await.unwrap();
            assert!(read.is_none(), "{id}");
        }
        assert!(!agent.lines("log").contains(&"session/load".into()));

        let agent = Agent::new(&["--missing-on-load"]);
        let read = agent.history().read(&agent.cwd(), "session-1").await;
        assert!(read.unwrap().is_none());
        agent.ended_processes().await;
    }

    #[tokio::test]
    async fn failures_are_reported_and_leave_no_process() {
        for (flag, reason) in [
            ("--malformed-list", "no `sessions` array"),
            ("--endless-pages", "the pages never end"),
            ("--no-list", "cannot list and load"),
            ("--exit-on-load", "history is locked"),
        ] {
            let agent = Agent::new(&[flag]);
            let read = agent.history().read(&agent.cwd(), "session-1").await;
            let error = read.unwrap_err().to_string();
            assert!(error.contains(reason), "{flag}: {error}");
            agent.ended_processes().await;
        }
    }
}
