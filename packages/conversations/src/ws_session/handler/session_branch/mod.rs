//! Provider-neutral orchestration for the Rewind & Fork actions.
//!
//! Both flows share a preamble — validate the target user message, resolve the
//! worktree + provider, stop any live turn — then diverge: rewind mutates the
//! session in place (code + conversation rolled back), fork branches the
//! conversation into a new session in the same worktree. Provider specifics
//! live entirely behind the `SessionBranching` capability; nothing here branches
//! on provider identity.

use crate::session_status::AgentStatus;
use crate::ws_session::runtime::detached_closes::DetachedCloseLease;
use crate::ws_session::runtime::detached_runtime::DetachedRuntime;
use crate::ws_session::runtime::helpers::{broadcast_session_error, report_if_unsaved};
use crate::ws_session::stream_readers;
mod fork;
mod fork_db;
mod rewind;
mod rewind_state;

pub(crate) use fork::handle_fork;
pub(crate) use rewind::handle_rewind;

use tracing::warn;

use super::super::persistence::WsSessionPersistence;
use super::super::protocol::{BranchPayload, WsEnvelope};
use super::helpers::{parse_session_id, send_error};
use super::session_control::{reply_and_broadcast, resolve_owner_sessions};
use super::types::{QueryState, SdkSessions, WsSender};
use crate::error::AppError;
use crate::sessions::reading_order::ReadingOrder;
use crate::state::ConversationsContext;
use cadencr_agents::adapter::{BranchContext, BranchError, RuntimeSpawnConfig};
use cadencr_agents::providers::runtime_adapter;

/// Resolved, validated inputs for a branch operation.
pub struct BranchInputs {
    pub db_session_id: i64,
    pub feature_id: i64,
    pub message_id: i64,
    pub provider_id: String,
    pub profile: Option<String>,
    pub cwd: std::path::PathBuf,
    /// Text of the cut user message — restored into the composer as a draft.
    pub message_text: String,
    /// 1-indexed position of the cut message among the session's user prompts.
    pub cut_user_ordinal: usize,
    /// The cut message's provider id, when captured (Claude: usually `None`, so
    /// surgery uses the ordinal). Reserved for providers that stamp it.
    pub cut_provider_uuid: Option<String>,
}

/// Why a branch could not even begin (surfaced as a typed WS error).
pub enum BranchAbort {
    SessionNotFound,
    NotAUserMessage,
    NoWorktree,
    /// The provider can't branch its context (not registered, or no
    /// `SessionBranching` capability). We refuse rather than silently completing
    /// the action against the full, untrimmed history.
    Unsupported(String),
    /// Transcript surgery failed (corrupt/missing/unreadable session file). We
    /// abort *before* mutating code or the conversation so nothing is left half
    /// rewound.
    Surgery(String),
    /// The provider no longer has the conversation to branch from.
    ConversationMissing(String),
    Db(String),
}

impl BranchAbort {
    fn code(&self) -> &'static str {
        match self {
            BranchAbort::SessionNotFound => "SESSION_NOT_FOUND",
            BranchAbort::NotAUserMessage => "INVALID_MESSAGE",
            BranchAbort::NoWorktree => "NO_WORKTREE",
            BranchAbort::Unsupported(_) => "UNSUPPORTED_BRANCHING",
            BranchAbort::Surgery(_) => "BRANCH_SURGERY_FAILED",
            BranchAbort::ConversationMissing(_) => "PROVIDER_CONVERSATION_MISSING",
            BranchAbort::Db(_) => "DB_ERROR",
        }
    }
    fn message(&self) -> String {
        match self {
            BranchAbort::SessionNotFound => "Session or message not found".to_string(),
            BranchAbort::NotAUserMessage => {
                "Rewind/Fork can only target a user message".to_string()
            }
            BranchAbort::NoWorktree => "This session has no worktree yet".to_string(),
            BranchAbort::Unsupported(msg)
            | BranchAbort::Surgery(msg)
            | BranchAbort::ConversationMissing(msg) => msg.clone(),
            BranchAbort::Db(msg) => msg.clone(),
        }
    }
}

impl From<AppError> for BranchAbort {
    fn from(err: AppError) -> Self {
        BranchAbort::Db(err.to_string())
    }
}
impl From<sqlx::Error> for BranchAbort {
    fn from(err: sqlx::Error) -> Self {
        BranchAbort::Db(err.to_string())
    }
}

pub fn parse_payload(envelope: &WsEnvelope, sender: &WsSender) -> Option<(BranchPayload, i64)> {
    let payload: BranchPayload = match serde_json::from_value(envelope.payload.clone()) {
        Ok(p) => p,
        Err(e) => {
            send_error(sender, &envelope.id, "INVALID_PAYLOAD", &e.to_string());
            return None;
        }
    };
    let Some(db_session_id) = parse_session_id(&payload.session_id) else {
        send_error(
            sender,
            &envelope.id,
            "INVALID_SESSION_ID",
            "session_id must be a numeric DB id",
        );
        return None;
    };
    Some((payload, db_session_id))
}

/// Validate the target message and resolve the worktree + provider. Returns a
/// typed abort (never panics) so every failure path produces a WS error.
pub async fn load_inputs(
    pool: &sqlx::SqlitePool,
    db_session_id: i64,
    message_id: i64,
) -> Result<BranchInputs, BranchAbort> {
    let session: Option<(i64, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT feature_id, runtime_provider, profile FROM agent_sessions WHERE id = ?",
    )
    .bind(db_session_id)
    .fetch_optional(pool)
    .await?;
    let (feature_id, provider_id, profile) = session.ok_or(BranchAbort::SessionNotFound)?;
    let provider_id = provider_id.unwrap_or_default();

    // Pull the cut message's type, text and provider uuid in one read — the
    // provider uuid lives on the same row, so a second query would be a wasted
    // round-trip on every rewind/fork.
    let message: Option<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT message_type, content, provider_message_uuid \
         FROM agent_messages WHERE id = ? AND session_id = ?",
    )
    .bind(message_id)
    .bind(db_session_id)
    .fetch_optional(pool)
    .await?;
    let (message_type, message_text, cut_provider_uuid) =
        message.ok_or(BranchAbort::SessionNotFound)?;
    if message_type != "user_message" {
        return Err(BranchAbort::NotAUserMessage);
    }

    let cut_user_ordinal = ReadingOrder::load(pool, db_session_id)
        .await?
        .cut_at(message_id)
        .ok_or(BranchAbort::SessionNotFound)?
        .ordinal;

    // The agent runs in the feature's worktree, or — for "on branch" features —
    // directly in the project folder. Rewind/fork must target whichever it is;
    // requiring a worktree would wrongly reject every non-worktree feature.
    let cwd =
        match cadencr_projects::workflow::worktree::resolve_feature_cwd(pool, feature_id).await {
            Ok(path) if !path.trim().is_empty() => std::path::PathBuf::from(path),
            _ => return Err(BranchAbort::NoWorktree),
        };

    Ok(BranchInputs {
        db_session_id,
        feature_id,
        message_id,
        provider_id,
        profile,
        cwd,
        message_text,
        cut_user_ordinal,
        cut_provider_uuid,
    })
}

pub fn report_abort(sender: &WsSender, envelope_id: &str, abort: BranchAbort) {
    send_error(sender, envelope_id, abort.code(), &abort.message());
}

/// Outcome of truncating the provider's context at the cut point.
pub enum TruncateOutcome {
    /// Surgery produced a new provider session whose context ends at the cut.
    Truncated(String),
    /// No prior context to keep — start fresh (no resume).
    Fresh,
}

impl TruncateOutcome {
    /// The runtime session id the branch should resume from: the freshly cut one,
    /// or `None` for a fresh start.
    pub fn into_session_id(self) -> Option<String> {
        match self {
            TruncateOutcome::Truncated(new_id) => Some(new_id),
            TruncateOutcome::Fresh => None,
        }
    }
}

/// Run the provider's transcript surgery. Returns a hard [`BranchAbort`] when the
/// provider can't branch or surgery fails, so the caller aborts the whole action
/// *before* touching code or the conversation — never completing a rewind/fork
/// that silently resumes the full, untrimmed history.
pub async fn truncate_context(
    inputs: &BranchInputs,
    source: Option<String>,
) -> Result<TruncateOutcome, BranchAbort> {
    let adapter = runtime_adapter(&inputs.provider_id);
    let branching = adapter
        .as_ref()
        .and_then(|adapter| adapter.session_branching());
    // The session's profile must still resolve, whatever the cut: starting
    // fresh would otherwise create a branch that fails on its first prompt.
    if let Some(branching) = branching {
        branching
            .check_profile(inputs.profile.as_deref())
            .await
            .map_err(|error| surgery_abort(inputs, error))?;
    }
    // Rewinding to (or before) the first prompt keeps no prior context.
    if inputs.cut_user_ordinal <= 1 {
        return Ok(TruncateOutcome::Fresh);
    }
    let Some(source) = source else {
        // The session never produced a provider session id — nothing to branch,
        // so there is no full history to accidentally carry over: start fresh.
        return Ok(TruncateOutcome::Fresh);
    };
    if adapter.is_none() {
        return Err(BranchAbort::Unsupported(format!(
            "Provider '{}' is not available, so this conversation can't be branched.",
            inputs.provider_id
        )));
    }
    let Some(branching) = branching else {
        return Err(BranchAbort::Unsupported(format!(
            "Rewind & Fork isn't supported for the '{}' provider yet.",
            inputs.provider_id
        )));
    };
    let ctx = BranchContext {
        cwd: inputs.cwd.clone(),
        profile: inputs.profile.clone(),
        source_runtime_session_id: source,
        cut_provider_uuid: inputs.cut_provider_uuid.clone(),
        cut_user_ordinal: inputs.cut_user_ordinal,
    };
    match branching.truncate_before(&ctx).await {
        Ok(result) => Ok(TruncateOutcome::Truncated(result.new_runtime_session_id)),
        Err(error) => Err(surgery_abort(inputs, error)),
    }
}

fn surgery_abort(inputs: &BranchInputs, error: BranchError) -> BranchAbort {
    warn!(
        inputs.db_session_id,
        error = %error,
        "transcript surgery failed; aborting branch before any mutation"
    );
    match error {
        BranchError::ConversationMissing(message) => BranchAbort::ConversationMissing(message),
        error => BranchAbort::Surgery(format!("The conversation couldn't be branched: {error}")),
    }
}

/// Interrupt and close any live turn for this session, then reset the handle to
/// `Pending` so the next prompt respawns (resuming whatever `runtime_session_id`
/// the DB then holds). The source provider session id is persisted to the DB
/// by the close, which runs once the sessions lock is released (see
/// `detached_runtime`). Spawns of the session wait while the caller holds the
/// returned lease, so it can rewrite the transcript and the resume id before
/// any new runtime reads them.
pub async fn stop_live_turn(
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
    db_session_id: i64,
) -> DetachedCloseLease {
    let effective =
        resolve_owner_sessions(sdk_sessions, &app_state.active_turns, db_session_id).await;
    let mut sessions = effective.lock().await;
    let branching = app_state
        .session_runtimes
        .begin_detached_close(db_session_id);
    let Some(handle) = sessions.get_mut(&db_session_id) else {
        return branching;
    };
    let Some(query) = handle.state.active_query() else {
        return branching;
    };
    // Weak: holding the runtime alive past its close could keep its reader's
    // stream open.
    let reader_runtime = std::sync::Arc::downgrade(&query);
    let (retired, feature_id, completed) = {
        // Flip status off `running` BEFORE closing so the per-turn reader reads
        // the close as benign (mirrors handle_clear / handle_destroy).
        let completed =
            WsSessionPersistence::mark_completed_static(&app_state.write_pool, db_session_id).await;
        let fresh = RuntimeSpawnConfig {
            cwd: handle.config.cwd.clone(),
            permission_mode: handle.desired_permission_mode.clone(),
            access_mode: handle.desired_access_mode.clone(),
            model: handle.desired_model.clone(),
            thinking_effort: handle.desired_thinking_effort.clone(),
            system_prompt: handle.config.system_prompt.clone(),
            env: handle.config.env.clone(),
            env_unset: handle.config.env_unset.clone(),
            profile: handle.config.claude_profile.clone(),
            overrides: handle.config.overrides.clone(),
            profile_revision: handle.config.profile_revision.clone(),
            profile_state_identity: handle.config.profile_state_identity.clone(),
            ..RuntimeSpawnConfig::default()
        };
        handle.state = QueryState::Pending(fresh);
        let retired =
            DetachedRuntime::of(handle, query, db_session_id, &app_state.session_runtimes);
        (retired, handle.feature_id, completed)
    };
    drop(sessions);
    let senders = &app_state.ws_feature_senders;
    let what = "that the agent stopped";
    report_if_unsaved(senders, feature_id, db_session_id, what, completed).await;
    retired.close_in(app_state).await;
    // The reader flushes the text it buffered once the close ends its stream.
    // A rewind deleting rows before that flush would make it miss its row and
    // report history it could not save; a fork would copy a truncated row.
    let timeout = stream_readers::TRANSCRIPT_SETTLE_TIMEOUT;
    if !stream_readers::wait_for_settled_transcript(&reader_runtime, timeout).await {
        warn!(
            db_session_id,
            "the stopped turn's reader was still writing when the branch went ahead"
        );
        let message = "The stopped turn was still saving its last text when the conversation was \
                       branched, so its end may be missing."
            .to_string();
        broadcast_session_error(senders, feature_id, "BRANCH_TRANSCRIPT_UNSETTLED", message).await;
    }
    // The stopped turn is over: end it in the status book and write its
    // closing line now. Ended later (a rewind announces idle once its DELETE
    // ran), the line would land below the cut as an orphan summary row.
    let statuses = &app_state.session_status_tx;
    statuses.broadcast(db_session_id, feature_id, AgentStatus::Idle, None);
    statuses
        .journal()
        .flush(&app_state.write_pool, &app_state.ws_feature_senders)
        .await;
    branching
}

/// The provider session id currently recorded for this session.
pub async fn current_runtime_session_id(
    pool: &sqlx::SqlitePool,
    db_session_id: i64,
) -> Option<String> {
    match sqlx::query_scalar::<_, Option<String>>(
        "SELECT runtime_session_id FROM agent_sessions WHERE id = ?",
    )
    .bind(db_session_id)
    .fetch_optional(pool)
    .await
    {
        Ok(row) => row.flatten(),
        Err(error) => {
            // Don't silently treat a real DB failure as "no prior session" — that
            // would quietly force a fresh-context branch. Log it; the caller still
            // degrades gracefully (TruncateOutcome::Fresh).
            warn!(db_session_id, error = %error, "failed to read runtime_session_id for branch");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn into_session_id_maps_each_outcome() {
        assert_eq!(
            TruncateOutcome::Truncated("new".into()).into_session_id(),
            Some("new".to_string()),
        );
        assert_eq!(TruncateOutcome::Fresh.into_session_id(), None);
    }

    #[test]
    fn branch_abort_exposes_typed_codes() {
        assert_eq!(
            BranchAbort::Unsupported("x".into()).code(),
            "UNSUPPORTED_BRANCHING"
        );
        assert_eq!(
            BranchAbort::Surgery("x".into()).code(),
            "BRANCH_SURGERY_FAILED"
        );
        // The carried message is surfaced verbatim to the user.
        assert_eq!(BranchAbort::Surgery("boom".into()).message(), "boom");
    }

    #[test]
    fn a_conversation_the_provider_lost_has_its_own_code() {
        let inputs = first_message_of(None);
        let abort = surgery_abort(
            &inputs,
            BranchError::ConversationMissing("Codex no longer has this conversation.".into()),
        );
        assert_eq!(abort.code(), "PROVIDER_CONVERSATION_MISSING");
        assert_eq!(abort.message(), "Codex no longer has this conversation.");

        let failed = surgery_abort(&inputs, BranchError::Surgery("boom".into()));
        assert_eq!(failed.code(), "BRANCH_SURGERY_FAILED");
    }

    fn first_message_of(profile: Option<&str>) -> BranchInputs {
        BranchInputs {
            db_session_id: 1,
            feature_id: 1,
            message_id: 1,
            provider_id: "claude_code".into(),
            profile: profile.map(ToOwned::to_owned),
            cwd: std::path::PathBuf::from("/tmp/cadencr-branch-test"),
            message_text: "first".into(),
            cut_user_ordinal: 1,
            cut_provider_uuid: None,
        }
    }

    /// The provider holds its prompts in the order it took them in: one that
    /// reads after the cut must not count, or the context is cut too late.
    #[tokio::test]
    async fn the_ordinal_counts_the_prompts_that_read_before_the_cut() {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/tmp/p');
             INSERT INTO features (id, project_id, title, status) VALUES (1, 1, 'f', 'active');
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 1, 'session');
             INSERT INTO agent_messages
                 (id, session_id, role, message_type, content, received_through) VALUES
               (1, 1, 'user', 'user_message', 'first', NULL),
               (2, 1, 'user', 'user_message', 'taken in late', 5),
               (3, 1, 'user', 'user_message', 'taken in with it', 5),
               (4, 1, 'user', 'user_message', 'never taken in', NULL),
               (5, 1, 'assistant', 'text', 'answer', NULL);",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (cut, expected) in [(1, 1), (2, 2), (3, 3), (4, 4)] {
            match load_inputs(&pool, 1, cut).await {
                Ok(inputs) => assert_eq!(inputs.cut_user_ordinal, expected, "cut at {cut}"),
                Err(abort) => panic!("cut at {cut}: {}", abort.message()),
            }
        }
    }

    /// Found in QA: a fork from the first message of a session whose profile
    /// was deleted created the fork, which only failed on its first prompt.
    /// It must abort before any mutation, like a cut after the first message.
    #[tokio::test]
    async fn a_first_message_branch_aborts_when_the_sessions_profile_is_gone() {
        let inputs = first_message_of(Some("deleted"));
        for source in [None, Some("source-session".to_string())] {
            match truncate_context(&inputs, source).await {
                Err(BranchAbort::Surgery(message)) => {
                    assert!(message.contains("profile 'deleted' not found"), "{message}");
                }
                Err(other) => panic!("unexpected abort: {}", other.message()),
                Ok(_) => panic!("a branch under a deleted profile must abort"),
            }
        }
    }

    #[tokio::test]
    async fn a_first_message_branch_under_a_live_profile_starts_fresh() {
        let outcome = truncate_context(&first_message_of(None), Some("source".into())).await;
        assert!(matches!(outcome, Ok(TruncateOutcome::Fresh)));
    }
}
