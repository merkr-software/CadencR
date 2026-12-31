//! Prewarm: start the runtime of a conversation the user just created, before
//! its first prompt, so that prompt skips the runtime's startup (a Claude CLI
//! takes seconds to load its plugins, hooks and MCP servers).
//!
//! Limits: only a conversation created moments ago, since this service
//! started, with no message and no resume id; never at app launch nor for a
//! restored conversation. When its first prompt runs in a new worktree, that
//! worktree is made now on a provisional branch and recorded by the prompt
//! (see [`take_provisional_worktree`]); unused, it is removed only when clean.
//! One warm runtime at a time, for three minutes at most. It sends nothing to the
//! model, shows no running state and notifies nobody until the first prompt
//! adopts it. The prompt adopts it only when it would spawn with exactly the
//! same inputs (see [`fingerprint`]) from the same commit and branch;
//! otherwise it is closed and the prompt spawns as usual.

mod eligibility;
mod fingerprint;
mod late_permission;
mod slot;

use std::sync::Arc;

use futures::FutureExt;
use serde_json::Value;
use tracing::{debug, warn};

use super::super::{QueryState, SdkSessions};
use super::prompt_checkpoint::capture_before_tools;
use super::prompt_pending_settings::apply_spawn_settings_to;
use crate::state::ConversationsContext;
use cadencr_agents::adapter::{AgentRuntimeSession, RuntimeSpawnConfig};
use cadencr_agents::runtime_adapter;
use cadencr_projects::workflow::worktree::{self, ProvisionalWorktree};
use eligibility::Placement;

/// Prewarm `db_session_id`'s runtime in the background when its conversation
/// qualifies; called once its `session.init` installed the pending handle.
pub(in crate::ws_session) fn prewarm_new_conversation(
    app_state: &ConversationsContext,
    sdk_sessions: &SdkSessions,
    (feature_id, db_session_id): (i64, i64),
) {
    // Unit tests drive `session.init` with no runtime to start, and the slot
    // is process-wide.
    if cfg!(test) || slot::holds(db_session_id) {
        return;
    }
    let app_state = app_state.clone();
    // Weak: a prewarm never keeps a session nobody views from retiring.
    let sdk_sessions = Arc::downgrade(sdk_sessions);
    tokio::spawn(async move {
        let settled = settled_home(&app_state.read_pool, feature_id);
        let prewarmed = async {
            let Some(home) = settled.await? else {
                return Ok(());
            };
            let Some(sessions) = sdk_sessions.upgrade() else {
                return Ok(());
            };
            let Some(spawn) = pending_spawn(&sessions, db_session_id).await else {
                return Ok(());
            };
            drop(sessions);
            prewarm(&app_state, db_session_id, spawn, &home).await
        };
        if let Err(error) = prewarmed.await {
            // Nothing waits on a prewarm: the first prompt spawns normally.
            warn!(db_session_id, %error, "could not prewarm the conversation's runtime");
        }
    });
}

/// How long a changed project waits before its agent starts: someone trying
/// one project after another starts a single agent, for the last one.
const PROJECT_SETTLE: std::time::Duration = std::time::Duration::from_millis(600);

/// The conversation's project, once it stopped changing. `None` when another
/// one was chosen meanwhile (its own `session.init` prewarms it) or the
/// conversation is gone.
async fn settled_home(
    pool: &sqlx::SqlitePool,
    feature_id: i64,
) -> Result<Option<eligibility::Home>, String> {
    let home = eligibility::home(pool, feature_id).await?;
    if home.as_ref().is_some_and(eligibility::Home::was_changed) {
        tokio::time::sleep(PROJECT_SETTLE).await;
        if eligibility::home(pool, feature_id).await? != home {
            return Ok(None);
        }
    }
    Ok(home)
}

async fn prewarm(
    app_state: &ConversationsContext,
    db_session_id: i64,
    (feature_id, provider_id, mut options): (i64, String, RuntimeSpawnConfig),
    home: &eligibility::Home,
) -> Result<(), String> {
    let pool = &app_state.read_pool;
    let Some(eligibility::Prewarm { placement, source }) =
        eligibility::prewarm(pool, feature_id, db_session_id, &options.cwd).await?
    else {
        debug!(db_session_id, "conversation does not qualify for a prewarm");
        return Ok(());
    };
    let Some(adapter) = runtime_adapter(&provider_id) else {
        return Ok(());
    };
    let permission = Arc::new(late_permission::LatePermissionHandler::default());
    options.permission_handler = Some(permission.clone());
    apply_spawn_settings_to(app_state, feature_id, db_session_id, &mut options)
        .map_err(|error| error.to_string())?;
    let markers = worktree::provisional_markers_dir()?;
    let admitted = || app_state.session_runtimes.accepting_prompts();
    let ids = (feature_id, db_session_id);
    let Some(mut claim) = claim_at_home(pool, ids, home, admitted).await? else {
        return Ok(());
    };
    // From here on the slot owns, and removes, what is made.
    if placement == Placement::NewWorktree {
        match make_worktree(pool, feature_id, &markers).await {
            Ok(made) => {
                move_into_worktree(&mut options, made.session_cwd());
                warm_agent_catalog(app_state.read_pool.clone(), options.cwd.clone());
                claim.worktree_ready(Some(made));
            }
            Err(error) => {
                claim.abandon();
                return Err(error);
            }
        }
    }
    if let Some(fallback) = adapter.spawn_mode_fallback(&options).await {
        options.permission_mode = Some(fallback);
    }
    let readiness = slot::Readiness {
        fingerprint: fingerprint::spawn_fingerprint(&provider_id, &options),
        permission,
        source,
    };
    claim.start(adapter, options, readiness);
    Ok(())
}

/// Claim the slot for a conversation still in the project the prewarm is for.
/// One deleted or moved before the claim was looked for in the slot too early
/// ([`slot::release_feature`]), so it is looked up again once claimed: from
/// there a deletion or a move finds the claim.
async fn claim_at_home(
    pool: &sqlx::SqlitePool,
    (feature_id, db_session_id): (i64, i64),
    home: &eligibility::Home,
    admitted: impl FnOnce() -> bool,
) -> Result<Option<slot::Claim>, String> {
    let Some(claim) = slot::claim(db_session_id, feature_id, admitted) else {
        return Ok(None);
    };
    let now = eligibility::home(pool, feature_id).await;
    if matches!(&now, Ok(Some(now)) if now == home) {
        return Ok(Some(claim));
    }
    claim.abandon();
    now.map(|_| None)
}

/// Move a runtime's spawn settings into its new worktree, the warm runtime's
/// and the first prompt's alike: only the folder changes. Both resolved the
/// profile against the project folder (`session.init`, then the prompt before
/// it records the worktree), so re-resolving it for the worktree on one side
/// (a Codex revision covers the folder's config layers) would make the warm
/// runtime's fingerprint differ from every prompt's.
pub fn move_into_worktree(options: &mut RuntimeSpawnConfig, worktree: &std::path::Path) {
    options.cwd = worktree.to_path_buf();
}

async fn make_worktree(
    pool: &sqlx::SqlitePool,
    feature_id: i64,
    markers: &std::path::Path,
) -> Result<ProvisionalWorktree, String> {
    let project_id = worktree::get_project_id_for_feature(pool, feature_id).await?;
    worktree::create_provisional(pool, feature_id, project_id, markers).await
}

/// `db_session_id`'s first prompt began: it is never prewarmed after.
pub(in crate::ws_session) fn note_first_prompt(db_session_id: i64) {
    slot::first_prompt_started(db_session_id);
}

/// The new worktree prewarmed for `feature_id`'s first prompt, waiting for it
/// while it is being made, for that prompt to record instead of making one:
/// only when the prompt still asks for a new worktree from the project's
/// current branch. A prompt placed elsewhere never waits for it; the warm
/// runtime, which runs in it, is then not adopted (see [`adopt_prewarmed`]).
pub(in crate::ws_session) async fn take_provisional_worktree(
    pool: &sqlx::SqlitePool,
    feature_id: i64,
) -> Result<Option<ProvisionalWorktree>, String> {
    let placement = eligibility::first_prompt_placement(pool, feature_id).await?;
    if placement != Some(Placement::NewWorktree) {
        return Ok(None);
    }
    Ok(slot::take_worktree(feature_id).await)
}

/// A worktree from [`take_provisional_worktree`] that could not be recorded:
/// removed in the background once the warm runtime running in it is closed.
pub(in crate::ws_session) fn give_back_worktree(made: ProvisionalWorktree) {
    slot::give_back(made);
}

/// Close `db_session_id`'s warm runtime: its first prompt spawns its own.
pub(in crate::ws_session) fn release_prewarmed(db_session_id: i64) {
    slot::release(db_session_id);
}

/// A conversation was deleted, or its project changed: its warm runtime is closed and the worktree made
/// ahead for its first prompt removed, without waiting for either to expire.
pub fn release_deleted_feature(feature_id: i64) {
    slot::release_feature(feature_id);
}

/// The service is starting: only conversations created from now on qualify,
/// and the provisional worktrees the last run left are removed.
pub fn on_service_start(read_pool: sqlx::SqlitePool) {
    eligibility::mark_service_start();
    match worktree::provisional_markers_dir() {
        Ok(markers) => worktree::sweep_provisional_markers(read_pool, markers),
        Err(error) => {
            warn!(%error, "could not look for provisional worktrees left by the last run")
        }
    }
}

/// Close the warm runtime: the service is stopping. Its worktree, if unused,
/// is removed at the next start.
pub async fn close_on_shutdown() {
    slot::close_all().await;
}

/// The process-wide slot's turn, for a test that fills or closes it.
#[cfg(test)]
pub use slot::TEST_TURN;

/// How long a quit waits for the warm runtime to start and close.
const QUIT_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// The desktop is quitting, its launch admission held (so nothing more is
/// prewarmed): close the warm runtime (one still starting included), so its
/// process is gone before the quit checks that every agent process stopped.
/// Its worktree, if unused, is removed at the next start.
pub async fn close_for_quit() -> Result<(), String> {
    tokio::time::timeout(QUIT_WAIT, slot::close_all())
        .await
        .map_err(|_| "The prewarmed agent is still starting".to_string())
}

/// The composer reloads the agent catalog for the worktree's folder once the
/// first prompt records it: probe it now, so that reload hits the cache instead
/// of holding the first answer for a cold probe (~300 ms).
fn warm_agent_catalog(pool: sqlx::SqlitePool, cwd: std::path::PathBuf) {
    tokio::spawn(async move {
        cadencr_agents::providers::provider_catalog_live_for_profile(&pool, Some(&cwd), None, None)
            .await;
    });
}

/// The spawn inputs the session's first prompt would start from.
async fn pending_spawn(
    sdk_sessions: &SdkSessions,
    db_session_id: i64,
) -> Option<(i64, String, RuntimeSpawnConfig)> {
    let sessions = sdk_sessions.lock().await;
    let handle = sessions.get(&db_session_id)?;
    let QueryState::Pending(options) = &handle.state else {
        return None;
    };
    if handle.resume_session_id.is_some() || options.resume_session_id.is_some() {
        return None;
    }
    Some((
        handle.feature_id,
        handle.runtime_provider.clone(),
        options.clone(),
    ))
}

/// What became of a first prompt offered to the prewarmed runtime.
pub(in crate::ws_session) enum Adoption {
    /// The prewarmed runtime took the prompt.
    Adopted(Box<dyn AgentRuntimeSession>),
    /// No runtime started with these inputs: checkpoint, then spawn one.
    Unavailable,
    /// The prewarmed runtime (dead since) refused the prompt after its
    /// checkpoint was taken: spawn one without taking it again.
    Refused,
}

/// Hand the first prompt to the conversation's prewarmed runtime when it was
/// started with exactly `options`, taking `checkpoint` before the agent's
/// first tool (see [`capture_before_tools`]).
pub(in crate::ws_session) async fn adopt_prewarmed(
    db_session_id: i64,
    provider_id: &str,
    options: &RuntimeSpawnConfig,
    content: &Value,
    checkpoint: impl std::future::Future<Output = ()> + Send + 'static,
) -> Adoption {
    if !slot::holds(db_session_id) {
        return Adoption::Unavailable;
    }
    let fingerprint = fingerprint::spawn_fingerprint(provider_id, options);
    let Some(warm) = slot::take(db_session_id, &fingerprint).await else {
        return Adoption::Unavailable;
    };
    warm.permission.adopt(options.permission_handler.clone());
    let mut runtime = warm.session;
    // Shared: a refused prompt waits for this capture rather than racing a
    // second one that could land last with the respawned agent's edits.
    let checkpoint = checkpoint.shared();
    capture_before_tools(runtime.tool_barrier(), checkpoint.clone()).await;
    match runtime.start_first_prompt(content.clone()).await {
        Ok(()) => Adoption::Adopted(runtime),
        Err(error) => {
            warn!(db_session_id, %error, "prewarmed runtime refused the first prompt; spawning anew");
            if let Err(error) = runtime.close().await {
                warn!(db_session_id, %error, "closing the refused prewarmed runtime failed");
            }
            checkpoint.await;
            Adoption::Refused
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use super::{adopt_prewarmed, eligibility, fingerprint, move_into_worktree, slot, Adoption};
    use cadencr_agents::adapter::{
        AgentRuntimeSession, RuntimeError, RuntimeMessageRx, RuntimePermissionMode,
        RuntimeSpawnConfig, RuntimeToolBarrier,
    };

    /// Cancelled right after it was made: the deletion went by before the slot
    /// was claimed, so nothing else would release it.
    #[tokio::test]
    async fn a_conversation_deleted_before_the_claim_is_not_prewarmed() {
        let _turn = slot::TEST_TURN.lock().await;
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p'); \
             INSERT INTO features (id, project_id, title) VALUES (910021, 1, 'F')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let ids = (910_021, 900_021);
        let home = eligibility::home(&pool, 910_021).await.unwrap().unwrap();
        let claim = super::claim_at_home(&pool, ids, &home, || true)
            .await
            .unwrap();
        claim.expect("it exists").abandon();

        // Moved to another project just before the claim: warmed for the old
        // one, it would hold the slot of the new one.
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (2, 'Q', '/tmp/q'); \
             UPDATE features SET project_id = 2, project_chosen_at = datetime('now')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let claim = super::claim_at_home(&pool, ids, &home, || true)
            .await
            .unwrap();
        assert!(claim.is_none());
        let home = super::settled_home(&pool, 910_021).await.unwrap().unwrap();

        sqlx::query("DELETE FROM features WHERE id = 910021")
            .execute(&pool)
            .await
            .unwrap();
        super::release_deleted_feature(910_021);
        let claim = super::claim_at_home(&pool, ids, &home, || true)
            .await
            .unwrap();
        assert!(claim.is_none());
        assert!(!slot::holds(900_021), "the slot is free for the next one");
    }

    /// A prewarmed runtime that died before the prompt: it holds its tools
    /// but refuses any input.
    struct DeadRuntime(Arc<RuntimeToolBarrier>);
    #[async_trait::async_trait]
    impl AgentRuntimeSession for DeadRuntime {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            tokio::sync::mpsc::channel(1).1
        }
        async fn session_id(&self) -> Option<String> {
            None
        }
        async fn stream_input(&self, _: serde_json::Value) -> Result<(), RuntimeError> {
            Err(RuntimeError::Generic("broken pipe".to_string()))
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn close(&mut self) -> Result<(), RuntimeError> {
            Ok(())
        }
        fn tool_barrier(&self) -> Option<Arc<RuntimeToolBarrier>> {
            Some(Arc::clone(&self.0))
        }
        async fn set_model(&self, _: &str) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn set_permission_mode(&self, _: RuntimePermissionMode) -> Result<(), RuntimeError> {
            Ok(())
        }
        fn pid(&self) -> Option<u32> {
            None
        }
    }

    /// A profile revision that depends on the folder (Codex's) was resolved
    /// for the project folder on both sides: the warm runtime moved into its
    /// worktree still matches the prompt that records that worktree.
    #[test]
    fn a_prewarmed_worktree_keeps_the_revision_the_prompt_sends_with() {
        let worktree = std::path::Path::new("/worktrees/feature-1");
        let resolved_for = |folder: &str| RuntimeSpawnConfig {
            cwd: "/project".into(),
            profile: Some("work".to_string()),
            profile_revision: Some(format!("config layers of {folder}")),
            ..RuntimeSpawnConfig::default()
        };
        let mut warm = resolved_for("/project");
        move_into_worktree(&mut warm, worktree);
        let mut prompt = resolved_for("/project");
        move_into_worktree(&mut prompt, worktree);
        assert_eq!(
            fingerprint::spawn_fingerprint("codex_cli", &warm),
            fingerprint::spawn_fingerprint("codex_cli", &prompt)
        );
        // Resolving it again for the worktree on one side only never matches.
        let mut re_resolved = resolved_for(&worktree.display().to_string());
        move_into_worktree(&mut re_resolved, worktree);
        assert_ne!(
            fingerprint::spawn_fingerprint("codex_cli", &re_resolved),
            fingerprint::spawn_fingerprint("codex_cli", &prompt)
        );
    }

    /// The prompt then spawns a runtime of its own (and takes no checkpoint
    /// again): the one already taken is done before that runtime can touch
    /// the tree.
    #[tokio::test]
    async fn a_refused_prompt_takes_its_checkpoint_once_before_respawning() {
        let _turn = slot::TEST_TURN.lock().await;
        let options = RuntimeSpawnConfig::default();
        let barrier = Arc::new(RuntimeToolBarrier::default());
        let warm = slot::Warm {
            session: Box::new(DeadRuntime(Arc::clone(&barrier))),
            fingerprint: fingerprint::spawn_fingerprint("claude_code", &options),
            permission: Arc::default(),
            source: None,
        };
        slot::claim(900_101, 900_101, || true).unwrap().ready(warm);
        let captures = Arc::new(AtomicUsize::new(0));
        let checkpoint = {
            let captures = Arc::clone(&captures);
            async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                captures.fetch_add(1, Ordering::SeqCst);
            }
        };

        let adoption = adopt_prewarmed(
            900_101,
            "claude_code",
            &options,
            &serde_json::json!("hi"),
            checkpoint,
        )
        .await;

        assert!(matches!(adoption, Adoption::Refused));
        assert_eq!(captures.load(Ordering::SeqCst), 1, "taken, and finished");
        tokio::time::timeout(Duration::from_secs(1), barrier.wait_open())
            .await
            .expect("the tool hold is released");
    }
}
