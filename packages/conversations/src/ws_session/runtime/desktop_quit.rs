use std::sync::Arc;
use std::time::Duration;

use crate::error::AppError;
use crate::state::ConversationsContext;
use crate::ws_session::stream_readers::wait_for_session_transcript;
use cadencr_agents::adapter::RuntimeSessionHandle;

use super::detached_runtime::close_context;
use super::helpers::{persist_and_close_runtime, persistable_resume_sid};
use super::prompt::prompt_runtime_config::reset_handle_to_pending;
use super::{QueryState, SdkSessions};

/// Called with launch admission closed. Even if a previous attempt retired a
/// runtime, its reader must finish saving the transcript before the quit marker.
pub(crate) async fn close_runtime(
    state: &ConversationsContext,
    session_id: i64,
) -> Result<Option<i64>, AppError> {
    let feature_id = match state.session_runtimes.get(session_id).await {
        Some(cell) => retire(state, &cell, session_id).await?,
        None => None,
    };
    if !wait_for_session_transcript(session_id).await {
        return Err(AppError::Conflict(format!(
            "Session {session_id} is still saving its transcript. Try quitting again."
        )));
    }
    Ok(feature_id)
}

async fn retire(
    state: &ConversationsContext,
    cell: &SdkSessions,
    session_id: i64,
) -> Result<Option<i64>, AppError> {
    let query = cell
        .lock()
        .await
        .get(&session_id)
        .and_then(|handle| handle.state.active_query());
    let Some(query) = query else {
        return Ok(None);
    };
    make_writer_available(state, &query, session_id).await;
    // Only detach once we own the writer of this exact runtime. On a
    // refusal, it remains attached and a retry will still find it.
    let (lease, mut runtime, provider, feature_id) = {
        let mut handles = cell.lock().await;
        let Some(handle) = handles.get_mut(&session_id) else {
            return Ok(None);
        };
        if matches!(handle.state, QueryState::Pending(_)) {
            return Ok(None);
        }
        if !handle.state.runs(Some(&query)) {
            return Err(still_busy(session_id));
        }
        let runtime = query
            .try_write_owned()
            .map_err(|_| still_busy(session_id))?;
        let provider = handle.runtime_provider.clone();
        let resume = persistable_resume_sid(runtime.as_ref(), &provider).await;
        let lease = state.session_runtimes.begin_detached_close(session_id);
        reset_handle_to_pending(handle, resume);
        (lease, runtime, provider, handle.feature_id)
    };
    let state = state.clone();
    let close = tokio::spawn(async move {
        let _lease = lease;
        persist_and_close_runtime(
            runtime.as_mut(),
            &close_context(&state),
            session_id,
            &provider,
            feature_id,
        )
        .await;
    });
    // The owned task retains its lease if it needs longer. A new launch or
    // quit waits for that same close instead of losing the detached runtime.
    tokio::time::timeout(Duration::from_secs(8), close)
        .await
        .map_err(|_| still_busy(session_id))?
        .map_err(|error| {
            AppError::internal(format!("Closing session {session_id} failed: {error}"))
        })?;
    Ok(Some(feature_id))
}

async fn make_writer_available(
    state: &ConversationsContext,
    query: &RuntimeSessionHandle,
    session_id: i64,
) {
    if tokio::time::timeout(Duration::from_millis(250), query.write())
        .await
        .is_ok()
    {
        return;
    }
    // A provider prompt can retain a read guard for the whole reply. Closing
    // its transport, when supported, also prevents a late admitted prompt
    // from starting after a cooperative cancel. The runtime reports being
    // terminated as an error: marked just before, its reader knows the quit
    // did it.
    let quit_closes = state.active_turns.quit_closes();
    if tokio::time::timeout(Duration::from_secs(3), async {
        let runtime = query.read().await;
        quit_closes.mark(session_id, Arc::downgrade(query));
        if !runtime.terminate_unresponsive_stop(format!("Stopping session {session_id} for quit")).await {
            quit_closes.unmark(session_id);
            if let Err(error) = runtime.interrupt_before_sleep().await {
                tracing::info!(session_id, %error, "could not interrupt session before closing it for quit");
            }
        }
    }).await.is_err() {
        tracing::warn!(session_id, "provider did not finish stopping its prompt before quit");
    }
    // Give the cancelled prompt time to release its guard, without holding
    // the cell or queuing a writer indefinitely.
    if tokio::time::timeout(Duration::from_secs(2), query.write())
        .await
        .is_err()
    {
        tracing::warn!(session_id, "session runtime is still in use during quit");
    }
}

fn still_busy(session_id: i64) -> AppError {
    AppError::Conflict(format!(
        "Session {session_id} is still closing. Try quitting again."
    ))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    use super::super::prompt::{spawn_stream_reader, PREWARM_TEST_TURN};
    use super::*;
    use crate::restart_continuations::{
        loopback_router, write_background_work, RESTART_MARKER_CONTENT,
    };
    use crate::test_support::fixture;
    use crate::ws_session::handler::tests::support::make_active_handle;
    use crate::ws_session::runtime::state::new_sdk_sessions;
    use cadencr_agents::adapter::{
        AgentRuntimeSession, RuntimeError, RuntimeEvent, RuntimeMessageRx, RuntimePermissionMode,
    };

    #[tokio::test]
    async fn dev_quit_keeps_the_runtime_if_recording_fails_then_closes_it_on_retry() {
        // A quit closes the process-wide warm slot other tests fill.
        let _turn = PREWARM_TEST_TURN.lock().await;
        let (pool, _, feature_id) = fixture().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (?, 'session', 'completed') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        let state = ConversationsContext::quiet(pool.clone());
        let cell = new_sdk_sessions();
        cell.lock()
            .await
            .insert(id, make_active_handle(feature_id, None));
        state
            .session_runtimes
            .bind_feature(id, feature_id, &cell)
            .await;
        write_background_work(&pool, id, "unopened", Some((chrono::Utc::now(), &[])))
            .await
            .unwrap();

        let router = loopback_router().with_state(state);
        // The quit dialog's default: background work resumes at the next start.
        let request = || {
            Request::post("/api/restart-continuations/prepare-desktop-quit")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"resume_agents":true}"#))
                .unwrap()
        };
        sqlx::raw_sql(
            "CREATE TRIGGER reject_capture BEFORE INSERT ON restart_continuations
             BEGIN SELECT RAISE(ABORT, 'capture unavailable'); END;",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(
            router.clone().oneshot(request()).await.unwrap().status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        assert!(cell.lock().await[&id].state.active_query().is_some());

        sqlx::query("DROP TRIGGER reject_capture")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            router.oneshot(request()).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
        assert!(matches!(
            cell.lock().await[&id].state,
            QueryState::Pending(_)
        ));
        let transcript: String = sqlx::query_scalar(
            "SELECT content FROM agent_messages WHERE session_id = ? AND message_type = 'turn_interrupted'",
        ).bind(id).fetch_one(&pool).await.unwrap();
        assert_eq!(
            transcript,
            crate::restart_continuations::RESTART_BACKGROUND_MARKER_CONTENT
        );
    }

    /// A provider that answers a prompt under the runtime's read guard, so a
    /// quit has to terminate it before it can close it.
    struct ReplyingRuntime {
        events: tokio::sync::mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
        failure: Option<&'static str>,
        terminated: Arc<tokio::sync::Notify>,
    }

    #[async_trait::async_trait]
    impl AgentRuntimeSession for ReplyingRuntime {
        fn take_message_rx(&mut self) -> RuntimeMessageRx {
            unreachable!("the test hands the stream to the reader")
        }
        async fn session_id(&self) -> Option<String> {
            Some("11111111-1111-4111-8111-111111111111".into())
        }
        async fn stream_input(&self, _: serde_json::Value) -> Result<(), RuntimeError> {
            self.terminated.notified().await;
            Err(RuntimeError::new("connection closed"))
        }
        async fn interrupt(&self) -> Result<(), RuntimeError> {
            Ok(())
        }
        async fn terminate_unresponsive_stop(&self, reason: String) -> bool {
            let error = match self.failure {
                Some(failure) => RuntimeError::new(failure),
                None => RuntimeError::stop_escalated(reason),
            };
            self.events.send(Err(error)).await.unwrap();
            self.terminated.notify_one();
            true
        }
        async fn close(&mut self) -> Result<(), RuntimeError> {
            Ok(())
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

    /// Quit, agents to be resumed, in the middle of a reply. Returns the rows
    /// written and the `session.error` payloads the viewer received.
    async fn quit_mid_reply(
        failure: Option<&'static str>,
    ) -> (Vec<(i64, String, String)>, Vec<serde_json::Value>) {
        // A quit closes the process-wide warm slot other tests fill.
        let _turn = PREWARM_TEST_TURN.lock().await;
        let (pool, _, feature_id) = fixture().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status)
             VALUES (?, 'session', 'running') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        let state = ConversationsContext::quiet(pool.clone());
        let (viewer, mut inbox) = tokio::sync::mpsc::unbounded_channel();
        state.ws_feature_senders.register(feature_id, viewer).await;

        let (events, message_rx) = tokio::sync::mpsc::channel(4);
        let runtime: RuntimeSessionHandle =
            Arc::new(tokio::sync::RwLock::new(Box::new(ReplyingRuntime {
                events,
                failure,
                terminated: Arc::default(),
            })));
        let mut handle = make_active_handle(feature_id, None);
        let QueryState::Active { query, .. } = &mut handle.state else {
            unreachable!("an active handle has a runtime")
        };
        *query = runtime.clone();
        let cell = new_sdk_sessions();
        cell.lock().await.insert(id, handle);
        state
            .session_runtimes
            .bind_feature(id, feature_id, &cell)
            .await;
        state.active_turns.begin_turn(id, &cell).await;
        spawn_stream_reader()
            .db_session_id(id)
            .feature_id(feature_id)
            .message_rx(message_rx)
            .runtime_session_handle(Arc::downgrade(&runtime))
            .sender(Default::default())
            .feature_senders(state.ws_feature_senders.clone())
            .write_pool(pool.clone())
            .session_status_tx(state.session_status_tx.clone())
            .sdk_sessions(cell)
            .runtime_provider("claude_code".into())
            .app_state(state.clone())
            .cleanup_session_on_end(false)
            .call();
        let guard = runtime.read_owned().await;
        let reply = tokio::spawn(async move { guard.stream_input(serde_json::Value::Null).await });

        let response = loopback_router()
            .with_state(state)
            .oneshot(
                Request::post("/api/restart-continuations/prepare-desktop-quit")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"resume_agents":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        reply.await.unwrap().unwrap_err();

        let rows = sqlx::query_as(
            "SELECT id, message_type, content FROM agent_messages
             WHERE session_id = ? AND message_type IN ('error', 'turn_interrupted') ORDER BY id",
        )
        .bind(id)
        .fetch_all(&pool)
        .await
        .unwrap();
        let mut errors = Vec::new();
        while let Ok(frame) = inbox.try_recv() {
            let axum::extract::ws::Message::Text(text) = frame else {
                continue;
            };
            let envelope: serde_json::Value = serde_json::from_str(&text).unwrap();
            if envelope["domain"] == "session" && envelope["action"] == "error" {
                errors.push(envelope["payload"].clone());
            }
        }
        (rows, errors)
    }

    #[tokio::test]
    async fn quitting_mid_reply_shows_an_interruption_and_no_error() {
        let (rows, errors) = quit_mid_reply(None).await;
        let shown: Vec<_> = rows.iter().map(|(_, kind, text)| (kind, text)).collect();
        assert_eq!(
            shown,
            [(
                &"turn_interrupted".to_string(),
                &RESTART_MARKER_CONTENT.to_string()
            )]
        );
        assert_eq!(errors, Vec::<serde_json::Value>::new());
    }

    #[tokio::test]
    async fn an_agent_failing_during_a_quit_still_shows_its_error() {
        let (rows, errors) = quit_mid_reply(Some("Provider overloaded")).await;
        let saved: Vec<_> = rows.iter().filter(|(_, kind, _)| kind == "error").collect();
        assert_eq!(saved.len(), 1);
        assert!(saved[0].2.starts_with("Provider overloaded"));
        // The live error names its saved row: a client that reads the
        // transcript again recognizes it instead of showing it twice.
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0]["agent_message_id"], saved[0].0);
    }
}
