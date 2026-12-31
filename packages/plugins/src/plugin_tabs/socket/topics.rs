//! The stream topics a plugin socket can subscribe to (§4.4), each fed by the
//! service's existing broadcaster and bound to the grant's feature/project.

use std::collections::HashMap;
use std::time::Duration;

use futures::FutureExt;
use serde_json::json;
use tokio::sync::{broadcast, mpsc};

use super::emitter::{Emitter, Frame};
use super::session_stream::{self, forward};
use super::subscriptions::{Cleanup, Started};
use crate::plugin_tabs::grants::{Conversation, Grant};
use crate::plugin_tabs::policy::Scope;
use crate::shared::file_tree_watch::start_off_runtime;
use crate::state::PluginsState;
use cadencr_conversations::session_status::SessionStatusEvent;
use cadencr_git::forge::PrStatusSnapshot;
use cadencr_projects::feature_events::{FeatureEvent, FeatureEventAction};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Topic {
    GitStatus,
    SessionStream,
    FilesChanges,
    ForgeStatus,
    FeatureEvents,
    SessionStatus,
    BackendEvents,
    ExecProcesses,
}

impl Topic {
    pub const ALL: [Topic; 8] = [
        Topic::GitStatus,
        Topic::SessionStream,
        Topic::FilesChanges,
        Topic::ForgeStatus,
        Topic::FeatureEvents,
        Topic::SessionStatus,
        Topic::BackendEvents,
        Topic::ExecProcesses,
    ];

    pub fn parse(name: &str) -> Option<Topic> {
        Topic::ALL.into_iter().find(|topic| topic.name() == name)
    }

    pub const fn name(self) -> &'static str {
        match self {
            Topic::GitStatus => "git.status",
            Topic::SessionStream => "session.stream",
            Topic::FilesChanges => "files.changes",
            Topic::ForgeStatus => "forge.status",
            Topic::FeatureEvents => "feature.events",
            Topic::SessionStatus => "session.status",
            Topic::BackendEvents => "backend.events",
            Topic::ExecProcesses => "exec.processes",
        }
    }

    pub const fn scope(self) -> Option<Scope> {
        Some(match self {
            Topic::GitStatus => Scope::GitRead,
            Topic::SessionStream => Scope::AgentObserve,
            Topic::FilesChanges => Scope::FilesRead,
            Topic::ForgeStatus => Scope::ForgeRead,
            Topic::FeatureEvents => Scope::FeaturesRead,
            Topic::SessionStatus => Scope::WorkspaceRead,
            Topic::BackendEvents | Topic::ExecProcesses => return None,
        })
    }
}

type StartError = (&'static str, String);

/// Register the source of `topic` for the grant; the forwarder runs once the
/// caller spawns it.
pub async fn start(
    topic: Topic,
    state: &PluginsState,
    grant: &Grant,
    emitter: Emitter,
    backend_topic: String,
) -> Result<Started, StartError> {
    // Every topic but the workspace's follows one conversation; a page has none.
    let conversation = || {
        grant
            .place
            .require_conversation()
            .map_err(|error| ("BINDING_DENIED", error.to_string()))
    };
    match topic {
        Topic::GitStatus => git_status(state, conversation()?.feature_id, emitter).await,
        Topic::SessionStream => Ok(session_stream::start(
            state,
            conversation()?.feature_id,
            emitter,
        )),
        Topic::FilesChanges => files_changes(state, conversation()?, emitter).await,
        // Broadcast receivers are created here, before `subscribed` is
        // replied, so no event after the reply can be missed.
        Topic::ForgeStatus => {
            let rx = state.projects.git.forge_events_tx.subscribe();
            Ok(detached(forge_status(
                state.clone(),
                rx,
                conversation()?.feature_id,
                emitter,
            )))
        }
        Topic::FeatureEvents => {
            let rx = state.projects.feature_events_tx.subscribe();
            Ok(detached(feature_events(
                state.clone(),
                rx,
                conversation()?.project_id,
                emitter,
            )))
        }
        Topic::SessionStatus => {
            let rx = state.conversations.session_status_tx.subscribe();
            Ok(detached(session_status(state.clone(), rx, emitter)))
        }
        Topic::BackendEvents => super::backend::start(state, grant, backend_topic, emitter)
            .await
            .map_err(super::backend::problem),
        Topic::ExecProcesses => exec_processes(state, grant, emitter),
    }
}

/// How long changes gather before the page is told: a chatty process writes
/// many lines at once, and the page reads the whole list each time.
const PROCESSES_SETTLE: Duration = Duration::from_millis(200);

/// "Read your processes again", for the page's own (§11.5).
fn exec_processes(
    state: &PluginsState,
    grant: &Grant,
    emitter: Emitter,
) -> Result<Started, StartError> {
    grant
        .place
        .require_page()
        .map_err(|error| ("BINDING_DENIED", error.to_string()))?;
    let mut changes = state.page_processes.subscribe_page(&grant.plugin_id);
    Ok(detached(async move {
        // The page may have read its list before this subscription was live.
        if !emitter.emit("exec", "processes.changed", &json!({})) {
            return;
        }
        while changes.changed().await.is_ok() {
            tokio::time::sleep(PROCESSES_SETTLE).await;
            // Whatever came meanwhile is covered by the event sent now.
            changes.mark_unchanged();
            if !emitter.emit("exec", "processes.changed", &json!({})) {
                return;
            }
        }
    }))
}

fn detached(future: impl std::future::Future<Output = ()> + Send + 'static) -> Started {
    Started {
        run: future.boxed(),
        cleanup: Cleanup::None,
    }
}

async fn git_status(
    state: &PluginsState,
    feature_id: i64,
    emitter: Emitter,
) -> Result<Started, StartError> {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let outcome = state
        .projects
        .git
        .git_watcher
        .subscribe(
            &state.projects.git,
            feature_id,
            tx.clone(),
            std::convert::identity,
        )
        .await;
    let snapshot = match outcome
        .status
        .map_err(|error| {
            use cadencr_git::feature_dir::{is_worktree_unavailable, WORKTREE_UNAVAILABLE};
            let code = if is_worktree_unavailable(&error) {
                WORKTREE_UNAVAILABLE
            } else {
                "GIT_STATUS_ERROR"
            };
            (code, error.to_string())
        })
        .and_then(|snapshot| match outcome.watcher {
            Some(Err(error)) => Err(("WATCHER_ERROR", error.to_string())),
            _ => Ok(snapshot),
        }) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            state.projects.git.git_watcher.unsubscribe_sender(&tx).await;
            return Err(error);
        }
    };
    let run = async move {
        if !emitter.emit("git", "status", &snapshot) {
            return;
        }
        let keep = |frame: &Frame<'_>| {
            frame.domain == "git" && matches!(&*frame.action, "status" | "status_error")
        };
        while let Some(message) = rx.recv().await {
            if !forward(&message, &emitter, keep) {
                return;
            }
        }
    };
    Ok(Started {
        run: run.boxed(),
        cleanup: Cleanup::GitWatcher(tx),
    })
}

/// A dedicated watcher of the feature's worktree, owned by the tab's
/// subscription: its events go out through the tab's emitter (which can
/// resync), not as editor WebSocket envelopes.
async fn files_changes(
    state: &PluginsState,
    conversation: Conversation,
    emitter: Emitter,
) -> Result<Started, StartError> {
    let root = cadencr_projects::projects::service::resolve_feature_editor_root(
        &state.read_pool,
        conversation.project_id,
        Some(conversation.feature_id),
    )
    .await
    .map_err(|error| ("BAD_REQUEST", error.to_string()))?;
    let (tx, mut rx) = broadcast::channel(16);
    let watcher = start_off_runtime(&root, tx)
        .await
        .map_err(|error| ("WATCHER_ERROR", error))?;
    let run = async move {
        // Dropping the watcher (task end or abort) stops it.
        let _watcher = watcher;
        loop {
            let open = match rx.recv().await {
                Ok(event) => emitter.emit(
                    "editor",
                    "file_tree.changed",
                    &json!({ "project_path": event.project_path }),
                ),
                Err(broadcast::error::RecvError::Lagged(_)) => emitter.resync(),
                Err(broadcast::error::RecvError::Closed) => false,
            };
            if !open {
                break;
            }
        }
    };
    Ok(detached(run))
}

async fn forge_status(
    state: PluginsState,
    mut rx: broadcast::Receiver<PrStatusSnapshot>,
    feature_id: i64,
    emitter: Emitter,
) {
    let snapshot = |status: Option<PrStatusSnapshot>| {
        status.is_none_or(|status| emitter.emit("git", "pr_status", &status))
    };
    if !snapshot(state.projects.git.forge_status.get(feature_id).await) {
        return;
    }
    loop {
        let open = match rx.recv().await {
            Ok(status) if status.feature_id == feature_id => {
                emitter.emit("git", "pr_status", &status)
            }
            Ok(_) => true,
            Err(broadcast::error::RecvError::Lagged(_)) => {
                snapshot(state.projects.git.forge_status.get(feature_id).await)
            }
            Err(broadcast::error::RecvError::Closed) => false,
        };
        if !open {
            return;
        }
    }
}

async fn feature_events(
    state: PluginsState,
    mut rx: broadcast::Receiver<FeatureEvent>,
    project_id: i64,
    emitter: Emitter,
) {
    // A feature shown in a list never changes project: remember what was
    // looked up. One not started yet can, and is announced once it is attached.
    let mut owners: HashMap<i64, Option<i64>> = HashMap::new();
    loop {
        let open = match rx.recv().await {
            Ok(event)
                if matches!(
                    event.action,
                    FeatureEventAction::Draft | FeatureEventAction::Attachments
                ) =>
            {
                true
            }
            Ok(event) => match owner(&state, &event, &mut owners).await {
                Ok(owner) if owner == Some(project_id) => {
                    emitter.emit("app", "feature_event", &event)
                }
                Ok(_) => true,
                Err(error) => {
                    tracing::warn!(%error, "cannot attribute a feature event to a project");
                    emitter.resync()
                }
            },
            Err(broadcast::error::RecvError::Lagged(_)) => emitter.resync(),
            Err(broadcast::error::RecvError::Closed) => false,
        };
        if !open {
            return;
        }
    }
}

/// The event's project, looked up when it omits it; `None` for a feature
/// already gone (it cannot be attributed and is not forwarded).
async fn owner(
    state: &PluginsState,
    event: &FeatureEvent,
    owners: &mut HashMap<i64, Option<i64>>,
) -> Result<Option<i64>, crate::error::AppError> {
    if let Some(project_id) = event.project_id {
        owners.insert(event.feature_id, Some(project_id));
        return Ok(Some(project_id));
    }
    if let Some(owner) = owners.get(&event.feature_id) {
        return Ok(*owner);
    }
    let owner = cadencr_projects::features::repository::project_id_for_feature(
        &state.read_pool,
        event.feature_id,
    )
    .await
    .map(Some)
    .or_else(|error| match error {
        crate::error::AppError::NotFound(_) => Ok(None),
        other => Err(other),
    })?;
    if owner.is_some() {
        owners.insert(event.feature_id, owner);
    }
    Ok(owner)
}

/// `rx` was subscribed before the snapshot is read, so nothing between the
/// two is lost.
async fn session_status(
    state: PluginsState,
    mut rx: broadcast::Receiver<SessionStatusEvent>,
    emitter: Emitter,
) {
    if !emit_session_status_snapshot(&state, &emitter) {
        return;
    }
    loop {
        let open = match rx.recv().await {
            Ok(event) => emitter.emit("app", "session_status.update", &event),
            Err(broadcast::error::RecvError::Lagged(_)) => {
                emit_session_status_snapshot(&state, &emitter)
            }
            Err(broadcast::error::RecvError::Closed) => false,
        };
        if !open {
            return;
        }
    }
}

/// The same snapshot `/ws` sends, running turns stamped with their start.
fn emit_session_status_snapshot(state: &PluginsState, emitter: &Emitter) -> bool {
    emitter.emit(
        "app",
        "session_status.snapshot",
        &state.conversations.session_status_tx.snapshot(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topics_round_trip_and_carry_their_scope() {
        for topic in Topic::ALL {
            assert_eq!(Topic::parse(topic.name()), Some(topic));
        }
        assert_eq!(Topic::parse("session.control"), None);
        assert_eq!(Topic::SessionStatus.scope(), Some(Scope::WorkspaceRead));
        assert_eq!(Topic::BackendEvents.scope(), None);
    }
}
