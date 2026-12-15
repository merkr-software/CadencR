use crate::domain::ws_session::protocol::WsSessionEvent;
use crate::domain::ws_session::runtime::output::OutputTarget;
use axum::extract::ws::Message;
use tracing::{debug, warn};

use crate::domain::agents::adapter::RuntimeEvent;
use crate::domain::agents::adapter::RuntimeStreamStatus;
use crate::domain::ws_session::protocol::{
    CommandsUpdatedPayload, SessionStreamStatusPayload, StreamStatusState, WsEnvelope,
    WsSessionAction,
};
use crate::domain::ws_session::{
    handler::commands::to_payload_commands, slash_commands::with_host_commands,
};

use super::prompt_receipt::prompt_received_envelope;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};
use crate::domain::ws_session::runtime::helpers::report_session_write_failure;

impl StreamReaderTask {
    /// See [`WsFeatureSenderRegistry::publish`].
    ///
    /// [`WsFeatureSenderRegistry::publish`]: crate::domain::ws_session::sender_registry::WsFeatureSenderRegistry::publish
    pub(in crate::domain::ws_session) async fn publish(&self, msg: Message) {
        self.feature_senders
            .publish(self.feature_id, &self.sender, msg)
            .await;
    }

    /// Send `msg` to this turn's owner socket and mirror it to any *other*
    /// devices viewing the same feature. Others are mirrored first so the owner
    /// send can move `msg` without a clone; in the common single-viewer case
    /// `broadcast_others` is a no-op. Returns `true` when the owner socket is
    /// gone, so callers can stop the loop exactly as a bare `send().is_err()`.
    pub(in crate::domain::ws_session) async fn send_and_mirror(&self, msg: Message) -> bool {
        self.feature_senders
            .send_and_mirror(self.feature_id, &self.sender, msg)
            .await
    }
}

pub(in crate::domain::ws_session) enum ForwardOutcome {
    Forwarded,
    NotHandled,
    SenderClosed,
    Suppressed,
}

pub(in crate::domain::ws_session) async fn forward_immediate_event(
    task: &StreamReaderTask,
    state: &mut StreamReaderState,
    runtime_event: &RuntimeEvent,
) -> ForwardOutcome {
    if let Some(message_uuid) = runtime_event.prompt_dropped_client_message_id() {
        super::followup_withdrawal::fail_stopped_followups(
            &task.write_pool,
            &task.feature_senders,
            task.feature_id,
            task.db_session_id,
            vec![message_uuid.to_string()],
        )
        .await;
        return ForwardOutcome::Suppressed;
    }
    if let Some(message_uuid) = runtime_event.prompt_sent_client_message_id() {
        note_prompt_sent(task, state, message_uuid).await;
        return ForwardOutcome::Suppressed;
    }
    if let Some(message_uuid) = runtime_event.prompt_received_client_message_id() {
        let answered = runtime_event.prompt_received_with_answer();
        if !persist_prompt_receipt(task, state, message_uuid, answered).await {
            return ForwardOutcome::Suppressed;
        }
        // Mirror to every viewer, not just the turn owner. With cross-device
        // steering the device that SENT this prompt may not be the turn owner
        // (e.g. the host steers a turn owned by a now-disconnected phone), so
        // sending the ack only to the owner socket would leave the real sender's
        // message stuck pending. Other viewers ignore an unknown
        // canonical message UUID, so mirroring is safe.
        return send_envelope(
            task,
            WsSessionAction::PromptReceived.as_str(),
            prompt_received_envelope(
                message_uuid.to_string(),
                crate::domain::ws_session::protocol::PromptReceiptState::ReceivedAgent,
            ),
            true,
        )
        .await;
    }

    if let Some(commands) = runtime_event.slash_commands_updated() {
        return send_envelope(
            task,
            "commands.updated",
            WsEnvelope::new(
                "commands",
                "updated",
                serde_json::to_value(CommandsUpdatedPayload {
                    commands: to_payload_commands(with_host_commands(
                        &task.runtime_provider,
                        commands.to_vec(),
                    )),
                    error: None,
                })
                .unwrap(),
            ),
            false,
        )
        .await;
    }

    if let Some(mode) = runtime_event.permission_mode_changed() {
        return super::stream_reader_mode_change::forward_agent_mode_change(task, mode).await;
    }

    if let Some(status) = runtime_event.stream_status() {
        return send_envelope(
            task,
            WsSessionAction::StreamStatus.as_str(),
            WsEnvelope::session_event(&WsSessionEvent::StreamStatus(stream_status_payload(status)))
                .expect("stream status payload should serialize"),
            true,
        )
        .await;
    }

    ForwardOutcome::NotHandled
}

/// Keep where the transcript ends as the message is sent; nothing is
/// written until its receipt, so an attempt that never arrives leaves none.
async fn note_prompt_sent(task: &StreamReaderTask, state: &mut StreamReaderState, uuid: &str) {
    state.sent_points.retain(|(sent, _)| sent != uuid);
    match crate::domain::sessions::user_messages::transcript_end(
        &task.write_pool,
        task.db_session_id,
    )
    .await
    {
        Ok(end) => state
            .sent_points
            .extend(end.map(|end| (uuid.to_string(), end))),
        Err(error) => {
            report_session_write_failure(
                &task.feature_senders,
                task.feature_id,
                task.db_session_id,
                "where the agent's answer to your message starts",
                &error,
            )
            .await;
        }
    }
}

/// A receipt that came with the answer (`answered`) keeps where the message
/// was sent, or no point at all: the answer then starts after the message.
async fn persist_prompt_receipt(
    task: &StreamReaderTask,
    state: &mut StreamReaderState,
    message_uuid: &str,
    answered: bool,
) -> bool {
    use crate::domain::sessions::user_messages::{
        record_agent_receipt, record_answered_receipt, update_delivery_state,
    };
    let (pool, session_id) = (&task.write_pool, task.db_session_id);
    let sent = (state.sent_points.iter())
        .position(|(sent, _)| sent == message_uuid)
        .map(|index| state.sent_points.swap_remove(index).1);
    let recorded = match (answered, sent) {
        (false, _) => record_agent_receipt(pool, session_id, message_uuid).await,
        (true, Some(through)) => {
            record_answered_receipt(pool, session_id, message_uuid, through).await
        }
        (true, None) => {
            update_delivery_state(pool, session_id, message_uuid, "received_agent").await
        }
    };
    match recorded {
        Ok(true) => {
            if !state
                .received_prompt_message_uuids
                .iter()
                .any(|received| received == message_uuid)
            {
                state
                    .received_prompt_message_uuids
                    .push(message_uuid.to_string());
            }
            true
        }
        Ok(false) => {
            // Unknown, or a follow-up a Stop withdrew (see `update_delivery_state`).
            warn!(task.db_session_id, %message_uuid, "ignored receipt for a prompt that is unknown or was withdrawn");
            false
        }
        Err(error) => {
            report_session_write_failure(
                &task.feature_senders,
                task.feature_id,
                task.db_session_id,
                "that the agent received your message",
                &error,
            )
            .await;
            false
        }
    }
}

/// Forward `envelope` to the turn's owner. When `mirror` is set, also relay it
/// to other devices viewing the feature. Stream content (`stream_status`) and
/// the `prompt_received` ack are mirrored (the sender may be a different device
/// than the turn owner); `commands.updated` is owner-only.
async fn send_envelope(
    task: &StreamReaderTask,
    label: &'static str,
    envelope: WsEnvelope,
    mirror: bool,
) -> ForwardOutcome {
    let msg = Message::Text(String::from(envelope).into());
    let owner_closed = if mirror {
        task.send_and_mirror(msg).await
    } else {
        task.sender.send(msg).is_err()
    };
    if owner_closed {
        debug!(
            task.db_session_id,
            "WebSocket sender closed during {label} forward"
        );
        return ForwardOutcome::SenderClosed;
    }
    ForwardOutcome::Forwarded
}

fn stream_status_payload(status: &RuntimeStreamStatus) -> SessionStreamStatusPayload {
    match status {
        RuntimeStreamStatus::Degraded { reason } => SessionStreamStatusPayload {
            state: StreamStatusState::Degraded,
            reason: Some(reason.clone()),
        },
        RuntimeStreamStatus::Recovered => SessionStreamStatusPayload {
            state: StreamStatusState::Recovered,
            reason: None,
        },
    }
}
