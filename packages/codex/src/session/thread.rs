//! The Codex thread a session runs. A spawned session opens it at once; a
//! prewarmed one waits for its first input. Opening a thread is what starts
//! the thread's MCP servers and Codex's startup prewarm, a `response.create`
//! with `generate: false` sent to the model as soon as those servers are up:
//! a prewarm must not send it before the user does.

use std::sync::OnceLock;

use codex_app_server_sdk_rs::AppServerEvent;
use serde_json::Value;
use tokio::sync::{broadcast, Mutex};

use super::super::runtime_error::map_sdk_error;
use super::CodexSession;
use crate::mcp_status;
use cadencr_agent_api::adapter::RuntimeError;
use cadencr_agent_api::discard::KeepFirst;

/// How to open the thread: `thread/start` or `thread/resume` params.
pub(crate) enum ThreadOpen {
    Start(Value),
    Resume(Value),
}

/// The thread still to open, and the MCP servers it starts.
pub(crate) struct PendingThread {
    pub(crate) open: ThreadOpen,
    pub(crate) mcp_server_names: Vec<String>,
    /// Its config holds the automatic MCP approvals (`trusted_mcp::is_automatic`).
    pub(crate) automatic: bool,
}

pub(super) struct SessionThread {
    id: OnceLock<String>,
    pending: Mutex<Option<PendingThread>>,
    mcp_listing: Mutex<Option<McpListing>>,
}

/// The MCP server statuses of a thread just opened, still to read.
struct McpListing {
    startup_events: broadcast::Receiver<AppServerEvent>,
    names: Vec<String>,
}

impl SessionThread {
    pub(super) fn new(pending: PendingThread) -> Self {
        Self {
            id: OnceLock::new(),
            pending: Mutex::new(Some(pending)),
            mcp_listing: Mutex::new(None),
        }
    }

    pub(super) fn id(&self) -> Option<&str> {
        self.id.get().map(String::as_str)
    }
}

impl CodexSession {
    /// The thread's id; empty until it is opened. Only a prewarmed session has
    /// none, and nothing but its first input (which opens it) and its close
    /// reach it before that: the prewarm slot hands that input over before it
    /// registers the runtime, whose message stream keeps the id from then on.
    pub(super) fn thread_id(&self) -> &str {
        self.thread.id().unwrap_or_default()
    }

    /// Open the thread unless it is open, and queue the init event with its
    /// MCP servers pending until [`Self::list_mcp_statuses`] reads them.
    pub(crate) async fn open_thread(&self) -> Result<(), RuntimeError> {
        if self.thread.id().is_some() {
            return Ok(());
        }
        let mut pending = self.thread.pending.lock().await;
        let Some(thread) = pending.take() else {
            return Ok(());
        };
        // Before the thread exists: its servers report their startup at once.
        let startup_events = self.client.subscribe();
        let opened = match &thread.open {
            ThreadOpen::Start(params) => self.client.thread_start(params.clone()).await,
            ThreadOpen::Resume(params) => self.client.thread_resume(params.clone()).await,
        };
        let handle = match opened {
            Ok(handle) => handle,
            Err(error) => {
                *pending = Some(thread);
                return Err(map_sdk_error(error));
            }
        };
        self.thread.id.keep_first(handle.id);
        *self.mcp_servers.write().await = mcp_status::pending_statuses(&thread.mcp_server_names);
        self.send_init_event().await;
        if matches!(thread.open, ThreadOpen::Resume(_)) {
            self.report_goal().await;
        }
        *self.thread.mcp_listing.lock().await = Some(McpListing {
            startup_events,
            names: thread.mcp_server_names,
        });
        Ok(())
    }

    /// Read the statuses of the MCP servers the thread opened, in the
    /// background, once: after its first turn started, since
    /// `mcpServerStatus/list` waits for every server and must not hold the
    /// `turn/start` behind it.
    pub(crate) async fn list_mcp_statuses(&self) {
        let Some(listing) = self.thread.mcp_listing.lock().await.take() else {
            return;
        };
        mcp_status::list_in_background()
            .client(self.client.clone())
            .thread_id(self.thread_id().to_owned())
            .startup_events(listing.startup_events)
            .expected_names(listing.names)
            .servers(self.mcp_servers.clone())
            .updates(self.local_tx.downgrade())
            .call();
    }
}
