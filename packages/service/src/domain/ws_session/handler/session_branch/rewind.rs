//! `branch.rewind` — roll a session's conversation **and** code back to the
//! state before a chosen user message, in place. The chosen message's text is
//! returned as a draft (NOT sent) so the user can edit and re-send.

use crate::domain::ws_session::protocol::{BranchNeedsConfirmPayload, WsSessionEvent};
use crate::shared::discard::IgnoreClosed;
use tracing::{info, warn};

use super::super::super::protocol::{BranchRewoundPayload, WsEnvelope};
use super::super::helpers::send_error;
use super::super::types::{SdkSessions, WsSender};
use super::rewind_state::{apply_rewind_state, RewindStateError};
use super::{
    current_runtime_session_id, load_inputs, parse_payload, reply_and_broadcast, report_abort,
    stop_live_turn, truncate_context, BranchInputs,
};
use crate::domain::checkpoints;
use crate::domain::conversations::state::ConversationsContext;
use crate::domain::session_status::AgentStatus;

/// Handle `session.branch.rewind`.
pub(crate) async fn handle_rewind(
    envelope: WsEnvelope,
    sender: &WsSender,
    sdk_sessions: &SdkSessions,
    app_state: &ConversationsContext,
) {
    let Some((payload, db_session_id)) = parse_payload(&envelope, sender) else {
        return;
    };
    let inputs = match load_inputs(&app_state.read_pool, db_session_id, payload.message_id).await {
        Ok(inputs) => inputs,
        Err(abort) => return report_abort(sender, &envelope.id, abort),
    };

    // Code rewind is available only when a pre-turn checkpoint exists. A DB
    // failure must NOT be read as "no checkpoint" — that would quietly skip the
    // code restore. Surface it instead.
    let checkpoint =
        match checkpoints::get_commit_sha(&app_state.read_pool, inputs.message_id).await {
            Ok(sha) => sha,
            Err(error) => return send_error(sender, &envelope.id, "DB_ERROR", &error.to_string()),
        };

    // Confirm gate: a checkpoint restore discards everything in the worktree
    // since the snapshot. If the worktree is dirty and the user hasn't confirmed,
    // ask first — never discard silently.
    if checkpoint.is_some() && !payload.confirm_discard && worktree_dirty(&inputs).await {
        let reply = WsSessionEvent::BranchNeedsConfirm(BranchNeedsConfirmPayload {
            session_id: db_session_id.to_string(),
            message_id: inputs.message_id,
            kind: "rewind".into(),
            reason: "Rewinding will discard uncommitted changes since this message.".into(),
        })
        .reply_to(&envelope.id)
        .expect("session event payload should serialize");
        sender
            .send(axum::extract::ws::Message::Text(String::from(reply).into()))
            .ignore_closed();
        return;
    }

    // Stop any live turn before mutating (interrupt + close, reset to Pending).
    // Held until the rewind is written: a prompt sent meanwhile spawns only
    // on the rewound transcript and resume id.
    let _branching = stop_live_turn(sdk_sessions, app_state, db_session_id).await;
    let source_runtime_session_id =
        current_runtime_session_id(&app_state.read_pool, db_session_id).await;

    // (context) Branch the provider transcript FIRST. If the provider can't
    // branch or surgery fails, abort here — none of the destructive steps (code
    // restore, message deletion, runtime-id swap) have run, so nothing is left
    // half-rewound. The live turn was already interrupted above, which is an
    // expected consequence of initiating a rewind.
    let new_runtime_session_id = match truncate_context(&inputs, source_runtime_session_id).await {
        Ok(outcome) => outcome.into_session_id(),
        Err(abort) => return report_abort(sender, &envelope.id, abort),
    };

    // (code + db) Restore code before deleting conversation rows. If a
    // checkpoint exists but cannot be restored, abort before DB mutation so the
    // conversation is never rewound without the corresponding code state.
    let code_outcome = match apply_rewind_state(
        &app_state.write_pool,
        &inputs,
        checkpoint.as_deref(),
        new_runtime_session_id.as_deref(),
    )
    .await
    {
        Ok(outcome) => outcome,
        Err(RewindStateError::CodeRestore(reason)) => {
            send_error(sender, &envelope.id, "CODE_RESTORE_FAILED", &reason);
            return;
        }
        Err(RewindStateError::Db(error)) => {
            send_error(sender, &envelope.id, "DB_ERROR", &error.to_string());
            return;
        }
    };
    crate::domain::goals::conversation_left(app_state, db_session_id);
    let (code_restored, code_restore_error) = code_outcome.to_wire();

    finish_rewind()
        .app_state(app_state)
        .sender(sender)
        .envelope_id(&envelope.id)
        .db_session_id(db_session_id)
        .inputs(&inputs)
        .truncated(new_runtime_session_id.is_some())
        .code_restored(code_restored)
        .maybe_code_restore_error(code_restore_error)
        .call()
        .await;
}

#[bon::builder]
async fn finish_rewind(
    app_state: &ConversationsContext,
    sender: &WsSender,
    envelope_id: &str,
    db_session_id: i64,
    inputs: &BranchInputs,
    truncated: bool,
    code_restored: bool,
    code_restore_error: Option<String>,
) {
    persist_rewind_draft(app_state, db_session_id, inputs).await;

    app_state.session_status_tx.broadcast(
        db_session_id,
        inputs.feature_id,
        AgentStatus::Idle,
        None,
    );

    info!(
        db_session_id,
        message_id = inputs.message_id,
        code_restored,
        truncated,
        "rewind complete"
    );

    reply_and_broadcast(
        app_state,
        sender,
        envelope_id,
        inputs.feature_id,
        &WsSessionEvent::BranchRewound(BranchRewoundPayload {
            session_id: db_session_id.to_string(),
            message_id: inputs.message_id,
            draft_text: inputs.message_text.clone(),
            code_restored,
            code_restore_error,
        }),
    )
    .await;
}

async fn persist_rewind_draft(
    app_state: &ConversationsContext,
    db_session_id: i64,
    inputs: &BranchInputs,
) {
    // Restore the cut message's text into the composer (unsent). The composer
    // restores from `feature_settings.draft_prompt` (the same store fork
    // writes), so persist there for it to survive a reload; also mirror it to
    // `agent_sessions.draft_prompt` for the session-scoped readers.
    if let Err(error) = crate::domain::workflow::worktree::set_setting(
        &app_state.write_pool,
        inputs.feature_id,
        "draft_prompt",
        &inputs.message_text,
    )
    .await
    {
        warn!(db_session_id, error = %error, "failed to persist rewind draft to feature settings");
    }
    if let Err(error) = crate::domain::sessions::repository::save_draft(
        &app_state.write_pool,
        db_session_id,
        Some(&inputs.message_text),
    )
    .await
    {
        warn!(db_session_id, error = %error, "failed to persist rewind draft");
    }
}

async fn worktree_dirty(inputs: &BranchInputs) -> bool {
    match checkpoints::is_dirty(&inputs.cwd).await {
        Ok(dirty) => dirty,
        Err(error) => {
            // Couldn't probe the worktree — fail safe toward the confirm prompt
            // rather than silently discarding changes we couldn't verify.
            warn!(
                inputs.db_session_id,
                error = %error,
                "could not check worktree status; requiring confirmation before discarding"
            );
            true
        }
    }
}
