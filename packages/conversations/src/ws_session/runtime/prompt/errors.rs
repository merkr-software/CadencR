use crate::ws_session::runtime::output::OutputTarget;
use sqlx::SqlitePool;

use crate::session_status::SessionStatusBroadcaster;
use crate::ws_session::persistence::WsSessionPersistence;

use super::super::helpers::send_state_not_saved;

/// Returns the saved row's id, or `None` when it could not be written.
#[bon::builder]
pub(in crate::ws_session) async fn persist_pause_and_send_session_error(
    pool: &SqlitePool,
    session_status_tx: &SessionStatusBroadcaster,
    sender: &impl OutputTarget,
    ref_id: &str,
    feature_id: i64,
    session_id: i64,
    code: &'static str,
    message: &str,
) -> Option<i64> {
    let agent_message_id =
        WsSessionPersistence::persist_error_message_static(pool, session_id, message, None).await;
    let paused = WsSessionPersistence::mark_paused_static(pool, session_id).await;
    session_status_tx.broadcast_turn_failed(session_id, feature_id);
    sender.report_error(code, message, ref_id, agent_message_id);
    if let Err(error) = paused {
        send_state_not_saved(sender, ref_id, "that the agent paused", &error);
    }
    agent_message_id
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ws_session::handler::tests::support::{insert_running_session, make_test_app_state};
    use crate::ws_session::runtime::saved_errors::test_support::assert_one_error_naming_its_row;

    /// An agent that could not start, a refused shell context, a failed branch.
    #[tokio::test]
    async fn a_prompt_failure_names_its_saved_row() {
        let state = make_test_app_state().await;
        insert_running_session(&state, 31, 1).await;
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();

        let saved = persist_pause_and_send_session_error()
            .pool(&state.write_pool)
            .session_status_tx(&state.session_status_tx)
            .sender(&sender)
            .ref_id("prompt-1")
            .feature_id(1)
            .session_id(31)
            .code("SDK_SPAWN_ERROR")
            .message("agent CLI not found")
            .call()
            .await;

        assert!(saved.is_some());
        assert_one_error_naming_its_row(&state.write_pool, &mut events, 31, "SDK_SPAWN_ERROR")
            .await;
    }
}
