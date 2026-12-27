//! The first prompt of a conversation another machine handed over: a
//! session's brief, followed by its caller, or a queued launch's own message.

use std::time::Duration;

use tokio::task::{JoinError, JoinHandle};

use super::super::mesh_follow::{self, dispatch_peer_prompt, persist_peer_prompt};
use crate::domain::git::workflow_service::LaunchCheckout;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::session_wire::{PeerBranch, PeerSpawnRequest};
use crate::domain::sessions::user_messages::PersistedUserMessage;
use crate::domain::ws_session::protocol::NewProjectBranchPayload;
use crate::domain::ws_session::runtime::application::{dispatch_launch_prompt, LaunchPrompt};
use crate::error::AppError;

/// How long the answer waits for a queued launch's first prompt to be
/// delivered (worktree setup, agent start) before reporting it still running.
const LAUNCH_DISPATCH_WAIT: Duration = Duration::from_secs(10);

/// A queued launch's first prompt, still starting when the answer left: its
/// outcome comes later ([`settle`]).
pub(crate) type PendingPrompt = JoinHandle<Result<(), AppError>>;

/// The conversation's first prompt: a handed-over session's brief, already
/// persisted with the caller's wait for its turn, or a queued launch's
/// message, persisted by the prompt path.
pub(super) enum FirstPrompt {
    Brief {
        message: PersistedUserMessage,
        reply_wait_id: i64,
    },
    Launch(LaunchPrompt),
}

impl FirstPrompt {
    pub(super) fn reply_wait_id(&self) -> Option<i64> {
        match self {
            Self::Brief { reply_wait_id, .. } => Some(*reply_wait_id),
            Self::Launch(_) => None,
        }
    }
}

/// Where the conversation's first prompt lands.
pub(super) struct Target<'a> {
    pub(super) from_node: &'a str,
    pub(super) feature_id: i64,
    pub(super) session_id: i64,
}

pub(super) async fn first_prompt(
    state: &McpControlContext,
    target: &Target<'_>,
    request: &PeerSpawnRequest,
    brief: String,
) -> Result<FirstPrompt, AppError> {
    let Some(source) = request.source_session_uuid.as_deref() else {
        return Ok(FirstPrompt::Launch(launch_prompt(request, brief)));
    };
    // Always armed: the brief's turn keeps the session followed (running)
    // until it ends, whether or not its end is delivered there. Armed with
    // the brief, so a stop never leaves a brief startup cannot hand over.
    let waiter = mesh_follow::Waiter {
        node_id: target.from_node,
        source_session_uuid: source,
    };
    let (message, wait) = persist_peer_prompt(
        state,
        target.feature_id,
        target.session_id,
        &brief,
        uuid::Uuid::new_v4(),
        Some(waiter),
    )
    .await?;
    let reply_wait_id = wait.ok_or_else(|| AppError::internal("the brief's wait was not armed"))?;
    Ok(FirstPrompt::Brief {
        message,
        reply_wait_id,
    })
}

/// A queued launch's first prompt: the user's own message, as the composer
/// would have sent it. Its uuid follows from the launch's, so a second
/// delivery of the same launch reconciles with the first.
fn launch_prompt(request: &PeerSpawnRequest, text: String) -> LaunchPrompt {
    let key = request.idempotency_key.as_deref().unwrap_or_default();
    LaunchPrompt {
        text,
        attachments: request.attachments.clone(),
        new_project_branch: match &request.branch {
            PeerBranch::ProjectBranch { base } => {
                Some(NewProjectBranchPayload { base: base.clone() })
            }
            _ => None,
        },
        message_uuid: uuid::Uuid::new_v5(
            &uuid::Uuid::NAMESPACE_URL,
            format!("cadencr:mesh-launch:{key}").as_bytes(),
        ),
    }
}

/// How the first prompt went when the answer leaves.
pub(super) struct Dispatched {
    /// It could not be delivered; the conversation exists.
    pub(super) error: Option<String>,
    /// A brief still being delivered (nothing to wait on here).
    pub(super) brief_pending: bool,
    /// A launch's prompt still starting.
    pub(super) pending: Option<PendingPrompt>,
}

/// Deliver the first prompt; report its outcome when it settles in time,
/// else that it is still running. `held` goes once the prompt is taken (or
/// refused): from then on the agent working there holds the folder.
pub(super) async fn dispatch(
    state: &McpControlContext,
    target: &Target<'_>,
    first: FirstPrompt,
    held: Option<LaunchCheckout>,
) -> Dispatched {
    // The user's own branch picker is not held back: the folder may have
    // left the launch's branch since its checkout.
    if let Some(held) = &held {
        if let Err(error) = held.still_on_branch().await {
            return Dispatched {
                error: Some(error.to_string()),
                brief_pending: false,
                pending: None,
            };
        }
    }
    let launch = match first {
        FirstPrompt::Brief {
            message,
            reply_wait_id,
        } => {
            let (error, brief_pending) = dispatch_peer_prompt(
                state,
                target.feature_id,
                target.session_id,
                message,
                Some(reply_wait_id),
            )
            .await;
            return Dispatched {
                error,
                brief_pending,
                pending: None,
            };
        }
        FirstPrompt::Launch(launch) => launch,
    };
    let (state, feature_id, session_id) = (state.clone(), target.feature_id, target.session_id);
    let mut task = tokio::spawn(async move {
        let dispatched =
            dispatch_launch_prompt(&state.conversations, feature_id, session_id, launch)
                .await
                .map(|outcome| outcome.delivery_confirmed());
        drop(held);
        dispatched
    });
    match tokio::time::timeout(LAUNCH_DISPATCH_WAIT, &mut task).await {
        Ok(joined) => Dispatched {
            error: outcome_of(joined),
            brief_pending: false,
            pending: None,
        },
        Err(_) => Dispatched {
            error: None,
            brief_pending: false,
            pending: Some(task),
        },
    }
}

/// The pending prompt's final outcome: why it did not start, if it did not.
pub(crate) async fn settle(pending: PendingPrompt) -> Option<String> {
    outcome_of(pending.await)
}

fn outcome_of(joined: Result<Result<(), AppError>, JoinError>) -> Option<String> {
    match joined {
        Ok(Ok(())) => None,
        Ok(Err(error)) => Some(error.to_string()),
        Err(error) => Some(format!("delivery task failed: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    async fn state() -> McpControlContext {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'P', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (43, 7, 'Handed over', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (888, 43, 'session', 'idle');",
        )
        .execute(&pool)
        .await
        .unwrap();
        McpControlContext::quiet(pool)
    }

    async fn count(state: &McpControlContext, sql: &'static str) -> i64 {
        sqlx::query_scalar(sql)
            .fetch_one(&state.read_pool)
            .await
            .unwrap()
    }

    /// The brief and its wait are written together. A stop between the two
    /// writes leaves neither (the caller's retry starts over), never a brief
    /// without its wait, which startup would not hand over; written, the
    /// brief is one startup hands over (armed wait, hand-over not begun).
    #[tokio::test]
    async fn a_brief_is_recorded_with_its_wait_or_not_at_all() {
        let state = state().await;
        let request: PeerSpawnRequest = serde_json::from_value(serde_json::json!({
            "project_id": 7,
            "initial_message": "Brief",
            "branch": { "mode": "new_worktree" },
            "source_session_uuid": "11111111-1111-4111-8111-111111111111",
        }))
        .unwrap();
        let target = Target {
            from_node: "node-a",
            feature_id: 43,
            session_id: 888,
        };
        // The service stops as the wait is written.
        sqlx::raw_sql(
            "CREATE TRIGGER stop BEFORE INSERT ON mesh_peer_reply_waits
             BEGIN SELECT RAISE(ABORT, 'service stopped'); END;",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        assert!(first_prompt(&state, &target, &request, "Brief".into())
            .await
            .is_err());
        assert_eq!(
            count(&state, "SELECT COUNT(*) FROM agent_messages").await,
            0
        );
        assert_eq!(
            count(&state, "SELECT COUNT(*) FROM agent_message_dispatches").await,
            0
        );

        sqlx::raw_sql("DROP TRIGGER stop")
            .execute(&state.write_pool)
            .await
            .unwrap();
        let first = first_prompt(&state, &target, &request, "Brief".into())
            .await
            .unwrap();
        let wait = first.reply_wait_id().expect("a brief");
        let startup_hands_over: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM mesh_peer_reply_waits w
             JOIN agent_message_dispatches d ON d.message_id = w.request_message_id
             JOIN agent_messages m ON m.id = w.request_message_id
             WHERE w.id = ? AND w.status = 'armed' AND d.status = 'pending'
               AND m.content = 'Brief' AND m.message_uuid IS NOT NULL",
        )
        .bind(wait)
        .fetch_one(&state.read_pool)
        .await
        .unwrap();
        assert_eq!(startup_hands_over, 1);
    }

    /// A launch "on branch" whose folder the user's own picker switched
    /// before its first prompt: the prompt does not run there, and why is
    /// its outcome.
    #[tokio::test]
    async fn a_folder_switched_before_the_first_prompt_runs_nothing_there() {
        use crate::shared::git_cli::run_git;
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        let seed = ["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q"];
        for args in [
            &["init", "-q", "-b", "main"][..],
            &[&seed[..], &["--allow-empty", "-m", "seed"]].concat(),
            &["branch", "other"],
        ] {
            run_git(args, repo).await.unwrap();
        }
        let state = state().await;
        sqlx::query("UPDATE projects SET path = ? WHERE id = 7")
            .bind(repo.to_str().unwrap())
            .execute(&state.write_pool)
            .await
            .unwrap();
        let held = crate::domain::git::workflow_service::checkout_project_branch(
            &state.projects.git,
            7,
            "other",
        )
        .await
        .unwrap();
        run_git(&["checkout", "-q", "main"], repo).await.unwrap();
        let request: PeerSpawnRequest = serde_json::from_value(serde_json::json!({
            "project_id": 7,
            "initial_message": "Brief",
            "branch": { "mode": "on_branch", "branch": "other" },
            "source_session_uuid": "11111111-1111-4111-8111-111111111111",
        }))
        .unwrap();
        let target = Target {
            from_node: "node-a",
            feature_id: 43,
            session_id: 888,
        };
        let first = first_prompt(&state, &target, &request, "Brief".into())
            .await
            .unwrap();

        let dispatched = dispatch(&state, &target, first, Some(held)).await;

        let error = dispatched.error.expect("not started");
        assert!(error.contains("left the branch `other`"), "{error}");
        assert!(!dispatched.brief_pending);
    }
}
