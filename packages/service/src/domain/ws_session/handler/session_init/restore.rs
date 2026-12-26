//! Pending user-input restoration for `session.init`.

use super::super::super::persistence::WsSessionPersistence;
use super::super::super::protocol::{permission_request_envelope, PermissionRequestPayload};
use super::super::WsSender;
use crate::domain::conversations::state::ConversationsContext;
use crate::domain::session_status::{AgentStatus, PendingKind};
use crate::domain::ws_session::runtime::helpers::{
    report_if_unsaved, send_session_error, SESSION_STATE_UNREADABLE,
};
use crate::shared::discard::IgnoreClosed;
use axum::extract::ws::Message;

pub(super) async fn restore_pending_or_idle(
    app_state: &ConversationsContext,
    sender: &WsSender,
    db_session_id: i64,
    feature_id: i64,
) {
    let row = match WsSessionPersistence::get_session_row(&app_state.read_pool, db_session_id).await
    {
        Ok(row) => row,
        Err(error) => {
            // Unknown is not "nothing pending": clearing here would erase a
            // gate the agent is still waiting on.
            tracing::error!(db_session_id, %error, "failed to read pending user input");
            send_session_error(
                sender,
                SESSION_STATE_UNREADABLE,
                format!(
                    "Cadencr could not read whether this conversation is waiting for you ({error}). Reopen it to try again."
                ),
            );
            return;
        }
    };
    if let Some((kind, payload)) = row.as_ref().and_then(|row| row.pending_gate_payload()) {
        send_pending(
            app_state,
            sender,
            db_session_id,
            feature_id,
            payload,
            kind.as_session_kind(),
        );
        return;
    }

    // No pending user input. Do NOT broadcast Idle if the turn is still
    // running on another connection — a second device opening the conversation
    // would otherwise reset the host's running status and elapsed timer. The
    // joining client already receives the live status via the session_status
    // snapshot it subscribed to at connect. We only clear + idle when the
    // session is genuinely not running.
    let turn_running = row.as_ref().is_some_and(|r| r.status == "running")
        || app_state
            .active_turns
            .owner_sessions(db_session_id)
            .await
            .is_some();
    if turn_running {
        return;
    }
    clear_stale_pending(app_state, db_session_id, feature_id).await;
}

fn send_pending(
    app_state: &ConversationsContext,
    sender: &WsSender,
    db_session_id: i64,
    feature_id: i64,
    payload: PermissionRequestPayload,
    kind: PendingKind,
) {
    let request_id = payload.request_id.clone();
    let envelope =
        permission_request_envelope(payload).expect("permission request payload should serialize");
    sender
        .send(Message::Text(String::from(envelope).into()))
        .ignore_closed();
    app_state
        .session_status_tx
        .broadcast_gate(db_session_id, feature_id, kind, request_id);
}

async fn clear_stale_pending(
    app_state: &ConversationsContext,
    db_session_id: i64,
    feature_id: i64,
) {
    // Unsaved, the columns still name a gate the next open would show again.
    let cleared = WsSessionPersistence::try_clear_all_pending_user_input_static(
        &app_state.write_pool,
        db_session_id,
    )
    .await;
    report_if_unsaved(
        &app_state.ws_feature_senders,
        feature_id,
        db_session_id,
        "that nothing is waiting for you",
        cleared,
    )
    .await;
    app_state
        .session_status_tx
        .broadcast(db_session_id, feature_id, AgentStatus::Idle, None);
}

#[cfg(test)]
mod tests {
    use super::restore_pending_or_idle;
    use crate::domain::conversations::state::ConversationsContext;
    use crate::domain::session_status::{AgentStatus, PendingKind};
    use axum::extract::ws::Message;
    use serde_json::json;
    use sqlx::SqlitePool;
    use tokio::sync::mpsc;

    async fn test_state() -> ConversationsContext {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            r#"CREATE TABLE agent_sessions (
                id INTEGER PRIMARY KEY, uuid TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
                feature_id INTEGER NOT NULL,
                agent_type TEXT NOT NULL DEFAULT 'session',
                status TEXT NOT NULL DEFAULT 'idle',
                runtime_provider TEXT,
                runtime_session_id TEXT,
                model TEXT,
                profile TEXT,
                permission_mode TEXT,
                codex_permission_mode TEXT DEFAULT 'default',
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                context_window INTEGER,
                pending_permission TEXT,
                pending_questions TEXT,
                thinking_effort TEXT,
                fast_mode INTEGER NOT NULL DEFAULT 0,
                runtime_overrides TEXT
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();
        ConversationsContext::quiet(pool)
    }

    #[test]
    fn pending_question_payload_accepts_reduced_shape() {
        let stored = json!({
            "tool_name": "AskUserQuestion",
            "tool_input": { "question": "Proceed?" },
            "request_id": "req_1",
            "pattern": null
        })
        .to_string();

        let row = crate::domain::ws_session::persistence::SessionRow {
            id: 1,
            feature_id: 1,
            runtime_provider: None,
            runtime_session_id: None,
            model: None,
            profile: None,
            permission_mode: None,
            codex_permission_mode: None,
            status: "running".into(),
            pending_permission: None,
            pending_questions: Some(stored),
            input_tokens: None,
            output_tokens: None,
            context_window: None,
            thinking_effort: None,
            fast_mode: false,
            runtime_overrides: None,
        };
        let (_, payload) = row.pending_gate_payload().expect("payload");
        assert_eq!(payload.request_id, "req_1");
        assert_eq!(payload.tool_name, "AskUserQuestion");
        assert_eq!(payload.tool_input["question"], "Proceed?");
    }

    #[test]
    fn pending_question_payload_accepts_legacy_full_shape() {
        let stored = json!({
            "request_id": "req_2",
            "tool_name": "AskUserQuestion",
            "tool_input": { "question": "Continue?" },
            "description": "Codex question",
            "pattern": null,
            "preview": null,
            "options": []
        })
        .to_string();

        let row = crate::domain::ws_session::persistence::SessionRow {
            pending_questions: Some(stored),
            ..test_session_row()
        };
        let (_, payload) = row.pending_gate_payload().expect("payload");
        assert_eq!(payload.request_id, "req_2");
        assert_eq!(payload.description.as_deref(), Some("Codex question"));
    }

    fn test_session_row() -> crate::domain::ws_session::persistence::SessionRow {
        crate::domain::ws_session::persistence::SessionRow {
            id: 1,
            feature_id: 1,
            runtime_provider: None,
            runtime_session_id: None,
            model: None,
            profile: None,
            permission_mode: None,
            codex_permission_mode: None,
            status: "running".into(),
            pending_permission: None,
            pending_questions: None,
            input_tokens: None,
            output_tokens: None,
            context_window: None,
            thinking_effort: None,
            fast_mode: false,
            runtime_overrides: None,
        }
    }

    #[tokio::test]
    async fn restore_pending_permission_emits_request_and_status() {
        let state = test_state().await;
        let payload = json!({
            "request_id": "perm_1",
            "tool_name": "Bash",
            "tool_input": { "command": "ls" },
            "description": "Run command",
            "pattern": null,
            "preview": null,
            "options": []
        })
        .to_string();
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, pending_permission) VALUES (1, 10, ?)",
        )
        .bind(payload)
        .execute(&state.write_pool)
        .await
        .unwrap();
        let mut status_rx = state.session_status_tx.subscribe();
        let (sender, mut rx) = mpsc::unbounded_channel();

        restore_pending_or_idle(&state, &sender, 1, 10).await;

        let Message::Text(text) = rx.recv().await.unwrap() else {
            panic!("expected text envelope");
        };
        assert!(text.contains("permission.request"));
        assert!(text.contains("perm_1"));
        let status = status_rx.recv().await.unwrap();
        assert_eq!(status.status, AgentStatus::Question);
        assert_eq!(status.kind, Some(PendingKind::Permission));
        assert_eq!(status.request_id.as_deref(), Some("perm_1"));
    }

    #[tokio::test]
    async fn restore_without_pending_input_clears_stale_columns_and_broadcasts_idle() {
        let state = test_state().await;
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, pending_permission) VALUES (2, 20, NULL)",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        // Every client still shows the gate whose columns have gone stale.
        state.session_status_tx.broadcast(
            2,
            20,
            AgentStatus::Question,
            Some(PendingKind::Permission),
        );
        let mut status_rx = state.session_status_tx.subscribe();
        let (sender, mut rx) = mpsc::unbounded_channel();

        restore_pending_or_idle(&state, &sender, 2, 20).await;

        assert!(rx.try_recv().is_err());
        let status = status_rx.recv().await.unwrap();
        assert_eq!(status.status, AgentStatus::Idle);
        assert_eq!(status.kind, None);
    }

    /// A failed read is not "nothing pending": the gate must survive and the
    /// client must hear why its state is unknown.
    #[tokio::test]
    async fn restore_with_unreadable_session_reports_error_and_keeps_status() {
        let state = test_state().await;
        sqlx::query("DROP TABLE agent_sessions")
            .execute(&state.write_pool)
            .await
            .unwrap();
        let mut status_rx = state.session_status_tx.subscribe();
        let (sender, mut rx) = mpsc::unbounded_channel();

        restore_pending_or_idle(&state, &sender, 4, 40).await;

        let Message::Text(text) = rx.try_recv().expect("an error envelope") else {
            panic!("expected text envelope");
        };
        assert!(text.contains("SESSION_STATE_UNREADABLE"), "{text}");
        assert!(status_rx.try_recv().is_err(), "no Idle broadcast");
    }

    /// A second device opening a *running* conversation (no pending input)
    /// must not broadcast Idle — that would reset the host's running status
    /// and elapsed timer. Regression guard for the multi-device status bug.
    #[tokio::test]
    async fn restore_on_running_session_does_not_broadcast_idle() {
        let state = test_state().await;
        sqlx::query(
            "INSERT INTO agent_sessions (id, feature_id, status, pending_permission) \
             VALUES (3, 30, 'running', NULL)",
        )
        .execute(&state.write_pool)
        .await
        .unwrap();
        let mut status_rx = state.session_status_tx.subscribe();
        let (sender, mut rx) = mpsc::unbounded_channel();

        restore_pending_or_idle(&state, &sender, 3, 30).await;

        // No permission/question envelope, and crucially no status broadcast.
        assert!(rx.try_recv().is_err());
        assert!(status_rx.try_recv().is_err());
    }
}
