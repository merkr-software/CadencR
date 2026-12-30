use super::super::helpers::runtime_session_id_message;
use super::mcp_servers::mcp_servers_message_if_init;
use super::stream_reader_quota::failure_code;
use super::stream_reader_resume::runtime_resume_support;
use super::stream_reader_task::{StreamReaderState, StreamReaderTask};
use super::stream_reader_task_event_phases::EventObservation;
use super::stream_reader_turn_state::{Activity, TurnEnd, TurnResult};
use crate::host::OwedReplies;
use crate::runtime_stream::{capture_runtime_session_id, persist_usage};
use crate::ws_session::persistence::{TranscriptPersistenceError, WsSessionPersistence};
use axum::extract::ws::Message;
use cadencr_agents::adapter::{AgentRuntimeAdapter, RuntimeEvent};
use tracing::{error, info};

impl StreamReaderTask {
    /// Process one runtime event. A closed owner socket is no longer fatal:
    /// every send becomes best-effort because the agent must keep running on
    /// the host after a client (e.g. a sleeping phone) disconnects. The reader
    /// stops only when the runtime stream itself ends, or via deferred teardown
    /// (see [`StreamReaderTask::maybe_teardown_orphaned`]).
    pub(in crate::ws_session) async fn handle_runtime_event(
        &self,
        state: &mut StreamReaderState,
        runtime_adapter: Option<&dyn AgentRuntimeAdapter>,
        persistence: &mut WsSessionPersistence,
        runtime_event: RuntimeEvent,
    ) {
        if runtime_event.mcp_servers_changed() {
            self.publish_current_mcp_servers().await;
            return;
        }
        if let Some(update) = runtime_event.quota_update() {
            self.record_quota_update(update).await;
            return;
        }
        if let Some(goal) = runtime_event.goal_update() {
            let known_session = state.runtime_session_id.as_deref();
            self.record_goal_update(known_session, &runtime_event, goal)
                .await;
            return;
        }
        if let Some(text) = runtime_event.prompt_suggestion() {
            self.offer_prompt_suggestion(text).await;
            return;
        }
        state.last_runtime_activity = tokio::time::Instant::now();
        state.diagnostics.record(runtime_event.raw_json());
        // Follow-ups acquire the runtime before the generation lock. Never
        // read it under that lock: a queued writer could deadlock both paths.
        let resume_support = if (state.runtime_session_id.is_none()
            && runtime_event.session_id().is_some())
            || runtime_event.result_error().is_some()
        {
            runtime_resume_support(self.runtime_session_handle.as_ref()).await
        } else {
            None
        };
        let generation_guard = if runtime_event.is_result() {
            Some(
                self.app_state
                    .active_turns
                    .lock_turn_generation(self.db_session_id)
                    .await,
            )
        } else {
            None
        };
        let observation = self
            .observe_runtime_event(state, &runtime_event, resume_support)
            .await;
        let result = match observation {
            EventObservation::Consumed => return,
            EventObservation::Activity(_) => None,
            EventObservation::Result(result) => Some(result),
        };
        if self
            .handle_before_persistence(
                state,
                runtime_adapter,
                persistence,
                &runtime_event,
                resume_support,
            )
            .await
        {
            return;
        }
        if self
            .surface_event_errors(state, persistence, &runtime_event, result)
            .await
        {
            return;
        }
        if let EventObservation::Activity(activity) = observation {
            if activity == Activity::Resumed {
                self.release_on_new_prompt(state).await;
            }
            if self
                .handle_non_result_signal(activity, &runtime_event)
                .await
            {
                return;
            }
        }

        let replies = self.capture_replies(result).await;
        self.persist_and_forward_event(state, runtime_adapter, persistence, &runtime_event, result)
            .await;
        // Queue delivery can begin a new generation in this same session.
        drop(generation_guard);
        if let Some(result) = result {
            self.continue_after_result(state, result, replies, &runtime_event)
                .await;
        }
    }

    pub(super) async fn capture_runtime_session_id(
        &self,
        state: &mut StreamReaderState,
        adapter: Option<&dyn AgentRuntimeAdapter>,
        runtime_event: &RuntimeEvent,
        resume_support: Option<bool>,
    ) {
        let Some(runtime_sid) =
            capture_runtime_session_id(runtime_event, state.runtime_session_id.as_deref())
        else {
            return;
        };
        // Negotiated capability belongs to the exact live runtime: when it
        // is gone, persisting its id would be a fail-open guess.
        let durable = if resume_support == Some(true) {
            adapter.and_then(|adapter| adapter.persistable_resume_session_id(Some(&runtime_sid)))
        } else {
            None
        };
        state.runtime_session_id = Some(runtime_sid.clone());
        state.usage_state.set_root_session_id(runtime_sid.as_str());
        let Some(persisted_sid) = durable else {
            self.publish(runtime_session_id_message(
                self.db_session_id,
                runtime_sid.as_str(),
                true,
            ))
            .await;
            return;
        };
        info!(self.db_session_id, runtime_session_id = %persisted_sid, "stream_reader: persisting runtime session_id to DB");
        self.check_write(
            WsSessionPersistence::persist_runtime_session_id_static(
                &self.write_pool,
                self.db_session_id,
                &self.runtime_provider,
                persisted_sid.as_str(),
            )
            .await,
            "its resume point",
        )
        .await;
        self.publish(runtime_session_id_message(
            self.db_session_id,
            persisted_sid.as_str(),
            true,
        ))
        .await;
    }

    pub(super) async fn send_mcp_servers_if_init(&self, runtime_event: &RuntimeEvent) {
        let message =
            mcp_servers_message_if_init(&self.sdk_sessions, self.db_session_id, runtime_event)
                .await;
        if let Some(message) = message {
            self.publish(message).await;
        }
    }

    async fn handle_non_result_signal(
        &self,
        activity: Activity,
        runtime_event: &RuntimeEvent,
    ) -> bool {
        match activity {
            Activity::BetweenTurns => return false,
            Activity::Continuing => {}
            Activity::Resumed => self.record_running_after_result().await,
            Activity::Started if runtime_event.is_turn_started_signal() => {
                self.record_running().await
            }
            Activity::Started => {
                self.app_state
                    .active_turns
                    .resume_turn(self.db_session_id)
                    .await
            }
        }
        self.session_status_tx
            .stream_event(self.db_session_id, self.feature_id, runtime_event);
        // An autonomous turn may only now have an entry in the status book.
        if matches!(activity, Activity::Started | Activity::Resumed) {
            self.reflect_reported_status(runtime_event);
        }
        runtime_event.is_turn_started_signal()
    }

    async fn persist_and_forward_event(
        &self,
        state: &mut StreamReaderState,
        runtime_adapter: Option<&dyn AgentRuntimeAdapter>,
        persistence: &mut WsSessionPersistence,
        runtime_event: &RuntimeEvent,
        result: Option<TurnResult>,
    ) {
        let usage_update = state
            .usage_state
            .apply_event(runtime_adapter, runtime_event);
        if usage_update.context_window_changed {
            let saved = WsSessionPersistence::update_context_window(
                &self.write_pool,
                self.db_session_id,
                usage_update.snapshot.context_window,
            )
            .await;
            self.report_usage_write(
                &mut state.context_window_save_failed,
                "its context window",
                saved.map(|()| true),
            )
            .await;
        }

        let persisted_message = match persistence
            .persist_runtime_event_buffered(runtime_event)
            .await
        {
            Ok(message) => message,
            Err(TranscriptPersistenceError::AwaitingReconciliation) => None,
            Err(error) => {
                error!(self.db_session_id, error = %error, "transcript persistence degraded");
                None
            }
        };
        self.publish_transcript_status(persistence, runtime_event.is_result())
            .await;
        // Only stream-event blocks carry a stamped model, so skip the lookup
        // entirely for other events on this per-delta hot path.
        let current_model = runtime_event
            .stream_event()
            .and_then(|_| persistence.current_model_for_event(runtime_event));
        if !usage_update.is_subagent {
            let saved = persist_usage(runtime_event, self.db_session_id, &self.write_pool).await;
            self.report_usage_write(&mut state.token_usage_save_failed, "its token usage", saved)
                .await;
        }
        // Any change is worth pushing, including a window that resolved on the
        // `init` event before this turn spent a token — without that the UI
        // keeps scaling by whatever window it last had (a different model's)
        // for the whole turn. The snapshot carries the persisted token totals,
        // so a window-only update restates them rather than blanking the bar.
        if usage_update.changed {
            self.send_usage_update(
                usage_update.snapshot.input_tokens,
                usage_update.snapshot.output_tokens,
                usage_update.snapshot.context_window,
            )
            .await;
        }

        let envelope = self
            .runtime_event_envelope(
                state,
                runtime_event,
                persisted_message,
                current_model,
                result,
            )
            .await;
        // Live forwarding continues even when transcript durability is degraded.
        // The event is mirrored to any other connected
        // device, so a gone owner socket is fine — keep streaming. A `None`
        // envelope means the turn-complete signal was intentionally withheld
        // because a background agent is still alive (issue #58) — keep the turn
        // lifecycle in `active` so the header timer doesn't reset on resume.
        if let Some(envelope) = envelope {
            self.publish(Message::Text(String::from(envelope).into()))
                .await;
        }
        // Write the deltas whose flush window has passed only after this
        // frame went out, so the frame itself never waits on SQLite. The write
        // still runs on this task: the next event waits for it (at most one
        // UPDATE per block per window), which keeps writes in stream order
        // and their failures on this event's durability path.
        self.flush_due_deltas(persistence).await;
    }

    async fn continue_after_result(
        &self,
        state: &mut StreamReaderState,
        result: TurnResult,
        replies: Option<Box<dyn OwedReplies>>,
        event: &RuntimeEvent,
    ) {
        if result.end == TurnEnd::Superseded {
            return;
        }
        let retrying = state.live_resume.is_some();
        self.launch_live_resume(state);
        if let TurnEnd::Interrupted(generation) = result.end {
            self.after_stopped_turn(generation).await;
        } else if !result.held {
            if retrying {
                // A fresh generation will answer the still-armed requests.
                state.runtime_hold.lock().deferred_reply = None;
            } else if let Some(replies) = replies {
                self.reply_after_result(state, event, replies).await;
            }
            if !retrying {
                let failure =
                    (result.end == TurnEnd::Failed).then(|| failure_code(&state.turn_state, event));
                self.check_quota_after_turn(failure).await;
            }
            self.after_turn_result(state).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::stream_reader_idle::tests::reader_state;
    use super::*;
    use crate::ws_session::protocol::WsEnvelope;
    use cadencr_agents::adapter::{
        AgentRuntimeSession, BackgroundAgentSignal, RuntimeError, RuntimeEventKind,
        RuntimeEventMetadata, RuntimeSpawnConfig, RuntimeStreamEvent,
    };
    use serde_json::json;
    use tokio::sync::mpsc::{self, UnboundedReceiver};

    fn listen(task: &mut StreamReaderTask) -> UnboundedReceiver<Message> {
        let (sender, inbox) = mpsc::unbounded_channel();
        task.sender = sender.into();
        inbox
    }

    fn next_envelope(inbox: &mut UnboundedReceiver<Message>) -> WsEnvelope {
        serde_json::from_str(inbox.try_recv().unwrap().to_text().unwrap()).unwrap()
    }

    fn persistence_for(task: &StreamReaderTask) -> WsSessionPersistence {
        WsSessionPersistence::with_session_id(
            task.write_pool.clone(),
            task.feature_id,
            Some(task.db_session_id),
        )
    }

    fn start() -> RuntimeEvent {
        RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::TurnStarted {
                source: cadencr_agents::adapter::RuntimeTurnStartedSource::ProviderActivity,
            },
        )
        .with_background_task_count(Some(1))
    }

    #[tokio::test]
    async fn a_superseded_stop_releases_old_work_and_rearms_background_resume_on_the_next_start() {
        use super::super::runtime_hold_registry;
        let (task, runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let id = task.db_session_id;
        let turns = &task.app_state.active_turns;
        let mut state = reader_state();
        let mut persistence = persistence_for(&task);
        let key = -97121;
        let _registration = runtime_hold_registry::register(
            key,
            &std::sync::Arc::downgrade(&runtime),
            &state.runtime_hold,
        );
        turns.begin_turn(id, &task.sdk_sessions).await;
        task.handle_runtime_event(&mut state, None, &mut persistence, start())
            .await;
        state
            .turn_state
            .track_background_agent(&BackgroundAgentSignal::Started {
                agent_id: "old".into(),
            });
        runtime_hold_registry::stop_by_user(key, &runtime);
        assert!(!state.runtime_hold.owes_resume());
        assert_eq!(turns.request_interruption(id, &runtime).await, Some(1));
        turns.begin_turn(id, &task.sdk_sessions).await;
        let late = RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result)
            .with_background_agent(Some(BackgroundAgentSignal::Finished {
                agent_id: "old".into(),
            }));
        task.handle_runtime_event(&mut state, None, &mut persistence, late)
            .await;
        assert!(!state.turn_state.has_background_agents());
        assert!(state.turn_state.has_completed_turn());
        task.handle_runtime_event(&mut state, None, &mut persistence, start())
            .await;
        assert!(state.runtime_hold.owes_resume());
    }

    #[tokio::test]
    async fn stale_detached_result_cannot_consume_the_stop_or_receipt_before_eof() {
        let (mut task, runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let mut inbox = listen(&mut task);
        let mut state = reader_state();
        let mut persistence = persistence_for(&task);
        let turns = &task.app_state.active_turns;
        let id = task.db_session_id;
        turns.begin_turn(id, &task.sdk_sessions).await;
        task.record_running().await;
        let uuid = uuid::Uuid::new_v4();
        persistence
            .persist_user_message_with_delivery(
                "Stop during start",
                uuid,
                Some("pending_agent"),
                None,
            )
            .await
            .unwrap();
        task.handle_runtime_event(
            &mut state,
            None,
            &mut persistence,
            RuntimeEvent::prompt_received_event(uuid.to_string()),
        )
        .await;
        let receipt = next_envelope(&mut inbox);
        assert_eq!(receipt.action, "prompt_received");
        assert_eq!(receipt.payload["message_uuid"], uuid.to_string());
        assert_eq!(receipt.payload["delivery_state"], "received_agent");
        assert!(inbox.try_recv().is_err());
        assert_eq!(turns.request_interruption(id, &runtime).await, Some(1));
        task.handle_runtime_event(
            &mut state,
            None,
            &mut persistence,
            RuntimeEvent::new(
                RuntimeEventMetadata::default(),
                RuntimeEventKind::DetachedReplyEnded,
            ),
        )
        .await;
        assert!(turns.is_running_generation(id, 1).await);
        assert!(inbox.try_recv().is_err());
        task.handle_reader_closed(&mut state).await;
        assert!(!turns.is_running_generation(id, 1).await);
        let ended = next_envelope(&mut inbox);
        assert_eq!(ended.action, "ended");
        assert_eq!(ended.payload["reason"], "turn_interrupted");
        assert_eq!(
            ended.payload["received_prompt_message_uuids"],
            json!([uuid.to_string()])
        );
        assert!(inbox.try_recv().is_err());
    }

    #[tokio::test]
    async fn consecutive_stops_only_end_the_current_prompt_on_its_own_result() {
        let (mut task, runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let mut inbox = listen(&mut task);
        let id = task.db_session_id;
        let turns = &task.app_state.active_turns;
        let mut state = reader_state();
        let mut persistence = persistence_for(&task);
        for generation in 1..=2 {
            turns.begin_turn(id, &task.sdk_sessions).await;
            task.handle_runtime_event(&mut state, None, &mut persistence, start())
                .await;
            assert_eq!(
                turns.request_interruption(id, &runtime).await,
                Some(generation)
            );
        }
        let result =
            || RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result);
        state.received_prompt_message_uuids.push("newer".into());
        task.handle_runtime_event(&mut state, None, &mut persistence, result())
            .await;
        assert!(turns.is_running_generation(id, 2).await);
        assert!(!state.turn_state.is_between_turns());
        assert_eq!(state.received_prompt_message_uuids, ["newer"]);
        assert!(inbox.try_recv().is_err());
        task.handle_runtime_event(&mut state, None, &mut persistence, result())
            .await;
        assert!(!turns.is_running_generation(id, 2).await);
        let end = next_envelope(&mut inbox);
        assert_eq!(end.payload["reason"], "turn_interrupted");
        assert!(state.received_prompt_message_uuids.is_empty());
    }

    #[tokio::test]
    async fn a_late_stopped_result_cannot_authorize_a_detached_end_of_the_next_prompt() {
        let (mut task, runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let mut inbox = listen(&mut task);
        let id = task.db_session_id;
        let turns = &task.app_state.active_turns;
        let mut state = reader_state();
        let mut persistence = persistence_for(&task);
        turns.begin_turn(id, &task.sdk_sessions).await;
        assert_eq!(turns.request_interruption(id, &runtime).await, Some(1));
        turns.begin_turn(id, &task.sdk_sessions).await;
        task.record_running().await;
        task.session_status_tx
            .broadcast_running(id, task.feature_id);
        let mut statuses = task.session_status_tx.subscribe();
        let event = |kind| RuntimeEvent::new(RuntimeEventMetadata::default(), kind);
        for kind in [
            RuntimeEventKind::Result,
            RuntimeEventKind::DetachedReplyEnded,
        ] {
            task.handle_runtime_event(&mut state, None, &mut persistence, event(kind))
                .await;
            assert!(turns.is_running_generation(id, 2).await);
            assert!(statuses.try_recv().is_err());
            assert!(inbox.try_recv().is_err());
        }
        task.handle_runtime_event(
            &mut state,
            None,
            &mut persistence,
            event(RuntimeEventKind::Result),
        )
        .await;
        assert!(!turns.is_running_generation(id, 2).await);
        assert_eq!(
            statuses.try_recv().unwrap().status,
            crate::session_status::AgentStatus::Idle
        );
        let end = next_envelope(&mut inbox);
        assert_eq!(end.action, "ended");
        assert_eq!(end.payload["reason"], "turn_complete");
        state.mcp_refresh.join_next().await.unwrap().unwrap();
        assert_eq!(next_envelope(&mut inbox).action, "mcp_servers");
        assert!(inbox.try_recv().is_err());
    }

    #[tokio::test]
    async fn held_acp_boundaries_keep_one_clock_and_one_persisted_turn_summary() {
        use crate::session_status::AgentStatus;

        let (task, _runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let mut state = reader_state();
        let id = task.db_session_id;
        let pool = &task.write_pool;
        let mut persistence = persistence_for(&task);
        task.record_running().await;
        let statuses = &task.session_status_tx;
        statuses.broadcast_running(id, task.feature_id);
        let session = id.to_string();
        let started_at = statuses.snapshot().states[&session]
            .clock
            .turn_started_at_ms;
        assert!(started_at.is_some());
        let mut status_rx = statuses.subscribe();

        let detached_end = || {
            RuntimeEvent::new(
                RuntimeEventMetadata::default(),
                RuntimeEventKind::DetachedReplyEnded,
            )
        };
        let hold = || {
            Some(BackgroundAgentSignal::Started {
                agent_id: "acp-background-work".into(),
            })
        };
        let resumed = || {
            RuntimeEvent::new(
                RuntimeEventMetadata::default(),
                RuntimeEventKind::StreamEvent {
                    event: RuntimeStreamEvent::MessageStart {
                        model: None,
                        input_tokens: None,
                    },
                    parent_tool_use_id: None,
                },
            )
        };
        for event in [
            RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result)
                .with_background_agent(hold()),
            resumed(),
            detached_end().with_background_agent(hold()),
            resumed(),
            RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Other)
                .with_background_agent(Some(BackgroundAgentSignal::Finished {
                    agent_id: "acp-background-work".into(),
                })),
        ] {
            task.handle_runtime_event(&mut state, None, &mut persistence, event)
                .await;
            let active = &statuses.snapshot().states[&session];
            assert_eq!(active.status, AgentStatus::Agent);
            assert_eq!(active.clock.turn_started_at_ms, started_at);
        }

        let summaries = "SELECT content FROM agent_messages WHERE session_id = ? AND message_type = 'turn_summary'";
        let journal = statuses.journal();
        journal.flush(pool, &task.feature_senders).await;
        let interim = sqlx::query_scalar::<_, String>(summaries)
            .bind(id)
            .fetch_all(pool)
            .await
            .unwrap();
        assert!(interim.is_empty());
        assert!(status_rx.try_recv().is_err());

        task.handle_runtime_event(&mut state, None, &mut persistence, detached_end())
            .await;
        assert_eq!(status_rx.try_recv().unwrap().status, AgentStatus::Idle);
        assert!(status_rx.try_recv().is_err());
        journal.flush(pool, &task.feature_senders).await;
        let completed = sqlx::query_scalar::<_, String>(summaries)
            .bind(id)
            .fetch_all(pool)
            .await
            .unwrap();
        assert_eq!(completed.len(), 1);
        let summary: serde_json::Value = serde_json::from_str(&completed[0]).unwrap();
        assert_eq!(summary["startedAtMs"].as_i64(), started_at);
    }

    #[tokio::test]
    async fn detached_completion_preserves_prompt_delivery_and_an_open_gate() {
        use crate::ws_session::persistence::PendingUserInput;

        let (task, _runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let mut state = reader_state();
        let id = task.db_session_id;
        let pool = &task.write_pool;
        let turns = &task.app_state.active_turns;
        let mut persistence = persistence_for(&task);
        let message_uuid = uuid::Uuid::new_v4();
        persistence
            .persist_user_message_with_delivery(
                "Still preparing to send",
                message_uuid,
                Some("pending_agent"),
                None,
            )
            .await
            .unwrap();
        turns.begin_turn(id, &task.sdk_sessions).await;
        state.turn_state.classify_result(
            &RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result),
            turns.current_generation(id).await,
            None,
        );
        state.turn_state.start_activity(None);

        // The newer foreground prompt is preparing, before its ACP request
        // has even taken the session's prompt lock.
        turns.begin_turn(id, &task.sdk_sessions).await;
        WsSessionPersistence::mark_running_static(pool, id)
            .await
            .unwrap();
        let end = RuntimeEvent::new(
            RuntimeEventMetadata::default(),
            RuntimeEventKind::DetachedReplyEnded,
        );
        state
            .turn_state
            .track_background_agent(&BackgroundAgentSignal::Started {
                agent_id: "older-work".into(),
            });
        let stale = end
            .clone()
            .with_background_agent(Some(BackgroundAgentSignal::Finished {
                agent_id: "older-work".into(),
            }));
        task.handle_runtime_event(&mut state, None, &mut persistence, stale)
            .await;
        assert!(!state.turn_state.has_background_agents());
        let row = WsSessionPersistence::get_session_row(pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.status, "running");
        assert!(!state.turn_state.is_between_turns());

        // When the detached reply belongs to the current generation, its
        // boundary closes the stream without deciding the pending question.
        state.turn_state.classify_result(
            &RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result),
            turns.current_generation(id).await,
            None,
        );
        let gate = json!({"request_id":"detached-gate", "tool_name":"AskUserQuestion"});
        WsSessionPersistence::set_pending_user_input_static(
            pool,
            id,
            &PendingUserInput::Question(&gate),
        )
        .await;
        task.handle_runtime_event(&mut state, None, &mut persistence, end)
            .await;
        assert!(state.turn_state.is_between_turns());
        let row = WsSessionPersistence::get_session_row(pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.status, "completed");
        let (_, payload) = row.pending_gate_payload().unwrap();
        assert_eq!(payload.request_id, "detached-gate");
        let delivery: String =
            sqlx::query_scalar("SELECT delivery_state FROM agent_messages WHERE message_uuid = ?")
                .bind(message_uuid.to_string())
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(delivery, "pending_agent");
    }

    #[tokio::test]
    async fn stale_background_release_does_not_interrupt_the_new_prompt() {
        check_background_release_after_new_prompt(false, RuntimeEventKind::DetachedReplyEnded)
            .await;
    }

    #[tokio::test]
    async fn stale_background_release_preserves_a_stop_of_the_new_prompt() {
        check_background_release_after_new_prompt(true, RuntimeEventKind::DetachedReplyEnded).await;
    }

    #[tokio::test]
    async fn a_background_notification_cannot_acknowledge_a_newer_stop() {
        check_background_release_after_new_prompt(true, RuntimeEventKind::Other).await;
    }

    async fn check_background_release_after_new_prompt(
        stop_new_prompt: bool,
        kind: RuntimeEventKind,
    ) {
        let (task, runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        let mut state = reader_state();
        let id = task.db_session_id;
        let pool = &task.write_pool;
        let turns = &task.app_state.active_turns;
        let mut persistence = persistence_for(&task);
        let result =
            || RuntimeEvent::new(RuntimeEventMetadata::default(), RuntimeEventKind::Result);

        turns.begin_turn(id, &task.sdk_sessions).await;
        let held = result().with_background_agent(Some(BackgroundAgentSignal::Started {
            agent_id: "older-work".into(),
        }));
        task.handle_runtime_event(&mut state, None, &mut persistence, held)
            .await;
        assert_eq!(turns.request_interruption(id, &runtime).await, Some(1));
        turns.begin_turn(id, &task.sdk_sessions).await;
        task.record_running().await;
        if stop_new_prompt {
            assert_eq!(turns.request_interruption(id, &runtime).await, Some(2));
        }

        let release = RuntimeEvent::new(RuntimeEventMetadata::default(), kind)
            .with_background_agent(Some(BackgroundAgentSignal::Finished {
                agent_id: "older-work".into(),
            }));
        task.handle_runtime_event(&mut state, None, &mut persistence, release)
            .await;
        assert!(!state.turn_state.has_background_agents());
        let row = WsSessionPersistence::get_session_row(pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.status, "running");

        task.handle_runtime_event(&mut state, None, &mut persistence, result())
            .await;
        let row = WsSessionPersistence::get_session_row(pool, id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.status, "completed");
        let interruption_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages WHERE session_id = ? AND message_type = 'turn_interrupted'",
        )
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(interruption_count, i64::from(stop_new_prompt));
    }

    struct BoundOwnerAdapter;
    #[async_trait::async_trait]
    impl AgentRuntimeAdapter for BoundOwnerAdapter {
        fn catalog_entry(&self) -> cadencr_agents::runtime::ProviderCatalogEntry {
            unreachable!("not a discovery test")
        }
        fn persistable_resume_session_id(&self, native: Option<&str>) -> Option<String> {
            native.map(|id| format!("owner-bound:{id}"))
        }
        fn resolve_resume_session_id(&self, stored: Option<&str>) -> Option<String> {
            stored?.strip_prefix("owner-bound:").map(ToOwned::to_owned)
        }
        async fn spawn(
            &self,
            _: serde_json::Value,
            _: RuntimeSpawnConfig,
        ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
            Err(RuntimeError::new(
                "the event test must never spawn a contributor",
            ))
        }
    }

    #[tokio::test]
    async fn first_runtime_event_persists_and_emits_the_bound_id_before_any_close() {
        let (mut task, runtime, _) = super::super::stream_reader_idle::tests::idle_task().await;
        task.runtime_provider = "pi".into();
        let mut receiver = listen(&mut task);
        let (viewer, mut viewer_receiver) = mpsc::unbounded_channel();
        task.feature_senders.register(task.feature_id, viewer).await;
        let mut state = reader_state();
        let event = RuntimeEvent::new(
            RuntimeEventMetadata {
                session_id: Some("native-session".into()),
                usage: None,
                context_window: None,
                raw: json!({"type":"system","subtype":"init"}),
            },
            RuntimeEventKind::Other,
        );
        let mut persistence = persistence_for(&task);
        task.handle_runtime_event(
            &mut state,
            Some(&BoundOwnerAdapter),
            &mut persistence,
            event,
        )
        .await;
        // A crash can happen here: no shutdown/close persistence has run.
        drop(runtime);
        let row = WsSessionPersistence::get_session_row(&task.write_pool, task.db_session_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            row.runtime_session_id.as_deref(),
            Some("owner-bound:native-session")
        );
        assert_eq!(
            BoundOwnerAdapter
                .resolve_resume_session_id(row.runtime_session_id.as_deref())
                .as_deref(),
            Some("native-session")
        );
        let message = receiver.try_recv().unwrap();
        assert!(message
            .to_text()
            .unwrap()
            .contains("owner-bound:native-session"));
        let envelope: crate::ws_session::protocol::WsEnvelope =
            serde_json::from_str(message.to_text().unwrap()).unwrap();
        assert_eq!(envelope.payload["config_ready"], true);
        assert_eq!(
            envelope.payload["session_id"],
            task.db_session_id.to_string()
        );
        let mirrored: crate::ws_session::protocol::WsEnvelope =
            serde_json::from_str(viewer_receiver.try_recv().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(mirrored.id, envelope.id);
        assert_eq!(
            mirrored.payload["session_id"],
            task.db_session_id.to_string()
        );
        assert_eq!(mirrored.payload["config_ready"], true);
        assert_eq!(state.runtime_session_id.as_deref(), Some("native-session"));
    }
}
