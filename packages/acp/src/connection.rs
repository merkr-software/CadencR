//! Session-local view of the MCP connections observed by the host.
//! The host owns server identification, sockets and the listener tasks it hands us.
use cadencr_agent_api::adapter::{
    RuntimeError, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, RuntimeMcpServerStatus,
};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;

use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ConnectionState {
    Configured,
    Connected,
    Disconnected,
    Unknown,
}

impl ConnectionState {
    fn status(self) -> &'static str {
        match self {
            Self::Configured => "configured",
            Self::Connected => "connected",
            Self::Disconnected => "disconnected",
            Self::Unknown => "unknown",
        }
    }
}

pub type ServerStates = HashMap<String, ConnectionState>;

#[derive(Default)]
pub struct Connections {
    statuses: Option<watch::Receiver<ServerStates>>,
    tasks: JoinSet<()>,
}

#[derive(Clone, Default)]
pub struct ConnectedServers(Option<watch::Receiver<ServerStates>>);

impl ConnectedServers {
    pub fn contains(&self, server: &str) -> bool {
        self.0.as_ref().is_some_and(|states| {
            states.has_changed().is_ok()
                && states.borrow().get(server) == Some(&ConnectionState::Connected)
        })
    }
}

impl Connections {
    pub fn new(statuses: watch::Receiver<ServerStates>, tasks: JoinSet<()>) -> Self {
        Self {
            statuses: Some(statuses),
            tasks,
        }
    }

    #[cfg(feature = "test-support")]
    pub fn receiver(&self) -> watch::Receiver<ServerStates> {
        self.statuses
            .clone()
            .expect("at least one server is being observed")
    }

    pub fn observed(&self) -> ConnectedServers {
        ConnectedServers(self.statuses.clone())
    }

    pub fn is_empty(&self) -> bool {
        self.statuses.is_none()
    }

    pub fn apply_initial(&mut self, statuses: &mut [RuntimeMcpServerStatus]) {
        if let Some(observed) = &mut self.statuses {
            overlay(&observed.borrow_and_update(), statuses, false);
        }
    }

    // Called after queueing the initial snapshot. The receiver remembers its
    // version, so any transition since then still wakes the relay.
    pub fn publish_changes(&mut self, events: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>) {
        if let Some(observed) = &self.statuses {
            self.tasks
                .spawn(publish_changes(observed.clone(), events.clone()));
        }
    }

    pub fn apply(&self, statuses: &mut [RuntimeMcpServerStatus]) {
        if let Some(observed) = &self.statuses {
            // Shutdown drains the task set. Retain the names for the final snapshot.
            overlay(&observed.borrow(), statuses, self.tasks.is_empty());
        }
    }

    pub fn apply_disconnected(&self, statuses: &mut [RuntimeMcpServerStatus]) -> bool {
        self.statuses
            .as_ref()
            .is_some_and(|states| overlay(&states.borrow(), statuses, true))
    }

    pub async fn stop(&mut self) {
        self.tasks.shutdown().await;
    }
}

fn overlay(states: &ServerStates, statuses: &mut [RuntimeMcpServerStatus], ended: bool) -> bool {
    let mut applied = false;
    for status in statuses.iter_mut().filter(|s| s.status == "unknown") {
        if let Some(&state) = states.get(&status.name) {
            let state = if ended {
                ConnectionState::Disconnected
            } else {
                state
            };
            status.status = state.status().into();
            applied = true;
        }
    }
    applied
}

async fn publish_changes(
    mut observed: watch::Receiver<ServerStates>,
    events: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) {
    while observed.changed().await.is_ok() {
        let Ok(permit) = events.reserve().await else {
            return;
        };
        // The consumer reads the latest snapshot. Changes during the wait
        // for queue capacity belong to this same invalidation.
        drop(observed.borrow_and_update());
        permit.send(Ok(RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::McpServersChanged,
        )));
    }
}
