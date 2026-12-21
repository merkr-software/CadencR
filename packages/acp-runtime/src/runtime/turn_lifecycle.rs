//! Prompt-turn lifecycle helpers.

use cadencr_agent_api::discard::IgnoreClosed;

use std::sync::{Arc, Mutex as StdMutex};

use serde_json::Value;
use tokio::sync::{mpsc, RwLock};

use cadencr_acp::AcpClient;
use cadencr_agent_api::adapter::{RuntimeError, RuntimeEvent, RuntimeUsage};

use super::detached_replies::DetachedReply;
use super::events_stream_blocks::{message_start_for, EventIndexer};
#[cfg(test)]
use super::prompt_reply::PromptReply;
pub(super) use super::prompt_reply::{request_prompt_with_cancel, request_registered_prompt};
use super::prompt_settlement::{publish_prompt_boundary, CompletePrompt};
use super::prompt_turn::{acp_prompt_blocks_from_content, build_prompt_params};
use super::provider_hooks::AcpProviderHooks;
use super::turn_result::{accounting_token_usage, turn_result};

pub use super::prompt_turn_lock::PromptTurnLock;

pub use cadencr_acp::runtime::turn_lifecycle::{PromptCancel, DEFAULT_CANCEL_GRACE};

#[bon::builder]
pub async fn drive_initial_prompt(
    client: &AcpClient,
    session_id_lock: &Arc<RwLock<Option<String>>>,
    current_model_lock: &Arc<RwLock<Option<String>>>,
    current_effort_lock: &Arc<RwLock<Option<String>>>,
    content: Value,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    indexer: &Arc<StdMutex<EventIndexer>>,
    context_window: Option<u64>,
    hooks: &dyn AcpProviderHooks,
    prompt_turn_lock: &PromptTurnLock,
    prompt_cancel: &PromptCancel,
) -> Result<(), RuntimeError> {
    let (turn_guard, admission, first) = prompt_turn_lock.begin().await;
    let session_id = session_id_lock
        .read()
        .await
        .clone()
        .ok_or_else(|| RuntimeError::new("ACP session_id missing for initial prompt"))?;
    let prompt = acp_prompt_blocks_from_content(content);
    hooks.validate_prompt_blocks(&prompt)?;
    let model = current_model_lock.read().await.clone();
    let effort = current_effort_lock.read().await.clone();
    if first {
        start_turn_on_model(tx, indexer, &session_id, model.clone()).await;
    }
    let params = build_prompt_params(
        &session_id,
        prompt,
        model.as_deref(),
        effort.as_deref(),
        false,
    );
    let epoch = if first {
        prompt_cancel.begin_prompt()
    } else {
        prompt_cancel.cancels()
    };
    let response_id = prompt_turn_lock
        .supports_steering()
        .then(|| uuid::Uuid::new_v4().to_string());
    let reply =
        request_registered_prompt(client, params, prompt_cancel, tx, epoch, || drop(admission))
            .await;
    CompletePrompt::builder()
        .client(client)
        .tx(tx)
        .indexer(indexer)
        .session_id(&session_id)
        .maybe_context_window(context_window)
        .hooks(hooks)
        .request(turn_guard)
        .first_in_turn(first)
        .cancel(prompt_cancel)
        .epoch(epoch)
        .maybe_response_id(response_id.as_deref())
        .build()
        .complete_initial(reply)
        .await;
    Ok(())
}

/// Latch the model a prompt is sent on and announce it at once: ACP only
/// synthesises a `message_start` before the agent's first text, so a turn
/// opening with tool calls would otherwise run unnamed on the "Working" line.
pub async fn start_turn_on_model(
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    indexer: &StdMutex<EventIndexer>,
    session_id: &str,
    model: Option<String>,
) {
    {
        let mut guard = indexer.lock().expect("EventIndexer poisoned");
        guard.detached_reply = DetachedReply::Inactive;
        guard.latch_turn_model(model.clone());
    }
    if model.is_some() {
        tx.send(Ok(message_start_for(Some(session_id), model.as_deref())))
            .await
            .ignore_closed();
    }
}

/// Drain open streaming blocks, then emit the per-turn `Result` envelope.
pub async fn finalize_turn(
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    indexer: &Arc<StdMutex<EventIndexer>>,
    session_id: Option<String>,
    context_window: Option<u64>,
    prompt_response_usage: Option<RuntimeUsage>,
    stop_reason: &str,
    response: &Value,
) {
    let pending = if stop_reason == "end_turn" {
        super::background_work::pending(response)
    } else {
        Some(false)
    };
    let event = turn_result(
        session_id,
        context_window,
        prompt_response_usage,
        stop_reason,
        response,
    )
    .with_token_usage(accounting_token_usage(response, None));
    publish_prompt_boundary(tx, indexer, stop_reason, pending, event).await;
}

#[cfg(test)]
mod tests {
    use super::{
        drive_initial_prompt, finalize_turn, request_prompt_with_cancel, start_turn_on_model,
        EventIndexer, PromptCancel, PromptReply, PromptTurnLock, DEFAULT_CANCEL_GRACE,
    };
    use crate::runtime::provider_hooks::AcpProviderHooks;
    use crate::runtime::test_support::spawn_event_barrier_acker;
    use crate::runtime::test_support::{build_in_memory_client, read_request};
    use cadencr_acp::AcpClient;
    use cadencr_agent_api::adapter::{RuntimePermissionMode, RuntimeStreamEvent};
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, DuplexStream};
    use tokio::sync::{mpsc, RwLock};

    struct NoUsageHooks;

    #[test]
    fn a_cancel_after_reading_the_count_is_seen() {
        let cancel = PromptCancel::new();
        let cancels = cancel.cancels();
        assert!(!cancel.cancelled_since(cancels));
        cancel.cancel_current_turn();
        assert!(cancel.cancelled_since(cancels));
        assert!(!cancel.cancelled_since(cancel.cancels()));
    }

    #[async_trait::async_trait]
    impl AcpProviderHooks for NoUsageHooks {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.to_string()
        }
        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
            input
        }
        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }
    }

    async fn reply_with_stop(stdout: &mut DuplexStream, id: Value, stop_reason: &str) {
        let frame = format!(
            "{}\n",
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "stopReason": stop_reason }
            })
        );
        stdout.write_all(frame.as_bytes()).await.unwrap();
    }

    #[tokio::test]
    async fn a_prompt_names_its_model_before_the_agent_writes_anything() {
        let (tx, mut rx) = mpsc::channel(4);
        let indexer = StdMutex::new(EventIndexer::default());
        start_turn_on_model(&tx, &indexer, "s1", Some("openai/gpt-6.1-terra".into())).await;
        assert_eq!(
            indexer.lock().unwrap().turn_model(),
            Some("openai/gpt-6.1-terra")
        );
        let event = rx.try_recv().unwrap().unwrap();
        assert!(matches!(
            event.stream_event(),
            Some(RuntimeStreamEvent::MessageStart { model: Some(model), .. })
                if model == "openai/gpt-6.1-terra"
        ));

        start_turn_on_model(&tx, &indexer, "s1", None).await;
        assert_eq!(indexer.lock().unwrap().turn_model(), None);
        assert!(rx.try_recv().is_err(), "no model, nothing to announce");
    }

    #[tokio::test]
    async fn finalize_turn_drains_open_text_block_before_emitting_result() {
        let (tx, mut rx) = mpsc::channel(8);
        let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
        // Open a streaming text block, simulating in-flight assistant text.
        indexer.lock().unwrap().open_text_block();
        finalize_turn(
            &tx,
            &indexer,
            Some("s-1".into()),
            None,
            None,
            "end_turn",
            &json!({}),
        )
        .await;
        let first = rx.recv().await.unwrap().unwrap();
        assert!(
            !first.is_result(),
            "expected ContentBlockStop before the Result event"
        );
        let second = rx.recv().await.unwrap().unwrap();
        assert!(second.is_result(), "Result event must follow the drain");
        assert!(indexer.lock().unwrap().current_text_index.is_none());
    }

    #[tokio::test]
    async fn finalize_turn_drains_on_cancelled_stop_reason() {
        let (tx, mut rx) = mpsc::channel(8);
        let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
        indexer.lock().unwrap().open_text_block();
        finalize_turn(
            &tx,
            &indexer,
            Some("s-1".into()),
            None,
            None,
            "cancelled",
            &json!({}),
        )
        .await;
        let first = rx.recv().await.unwrap().unwrap();
        assert!(!first.is_result());
        let second = rx.recv().await.unwrap().unwrap();
        assert!(second.is_result());
        assert_eq!(second.raw_json()["stop_reason"], "cancelled");
    }

    #[tokio::test]
    async fn finalize_turn_emits_only_result_when_no_block_was_open() {
        let (tx, mut rx) = mpsc::channel(4);
        let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
        finalize_turn(
            &tx,
            &indexer,
            Some("s-1".into()),
            None,
            None,
            "end_turn",
            &json!({}),
        )
        .await;
        let event = rx.recv().await.unwrap().unwrap();
        assert!(event.is_result());
        assert!(rx.try_recv().is_err(), "no extra events expected");
    }

    fn make_lock() -> PromptTurnLock {
        PromptTurnLock::default()
    }

    #[tokio::test]
    async fn drive_initial_prompt_serialises_concurrent_callers_through_the_lock() {
        // Two concurrent `drive_initial_prompt` calls (proxy for two
        // `stream_input` calls) must hit the wire in sequence: first call
        // sends, the second blocks on the lock until the first response
        // returns and its drain runs.
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        spawn_event_barrier_acker(&client);
        let session_id = Arc::new(RwLock::new(Some("s-1".to_string())));
        let model = Arc::new(RwLock::new(None));
        let effort = Arc::new(RwLock::new(None));
        let indexer = Arc::new(StdMutex::new(EventIndexer::default()));
        let lock = make_lock();
        let cancel = PromptCancel::new();
        let hooks = Arc::new(NoUsageHooks);
        let (tx, mut rx) = mpsc::channel(16);

        let first = tokio::spawn({
            let client = client.clone();
            let session_id = Arc::clone(&session_id);
            let model = Arc::clone(&model);
            let effort = Arc::clone(&effort);
            let indexer = Arc::clone(&indexer);
            let lock = Arc::clone(&lock);
            let cancel = cancel.clone();
            let tx = tx.clone();
            let hooks = Arc::clone(&hooks);
            async move {
                drive_initial_prompt()
                    .client(&client)
                    .session_id_lock(&session_id)
                    .current_model_lock(&model)
                    .current_effort_lock(&effort)
                    .content(json!("first"))
                    .tx(&tx)
                    .indexer(&indexer)
                    .hooks(hooks.as_ref())
                    .prompt_turn_lock(&lock)
                    .prompt_cancel(&cancel)
                    .call()
                    .await
            }
        });

        let first_req = read_request(&mut agent_stdin).await;
        assert_eq!(first_req["params"]["prompt"][0]["text"], "first");
        let first_id = first_req["id"].clone();

        // Second caller should block on the lock and not emit yet.
        let second = tokio::spawn({
            let client = client.clone();
            let session_id = Arc::clone(&session_id);
            let model = Arc::clone(&model);
            let effort = Arc::clone(&effort);
            let indexer = Arc::clone(&indexer);
            let lock = Arc::clone(&lock);
            let cancel = cancel.clone();
            let hooks = Arc::clone(&hooks);
            async move {
                drive_initial_prompt()
                    .client(&client)
                    .session_id_lock(&session_id)
                    .current_model_lock(&model)
                    .current_effort_lock(&effort)
                    .content(json!("second"))
                    .tx(&tx)
                    .indexer(&indexer)
                    .hooks(hooks.as_ref())
                    .prompt_turn_lock(&lock)
                    .prompt_cancel(&cancel)
                    .call()
                    .await
            }
        });
        let mut peek = String::new();
        let blocked =
            tokio::time::timeout(Duration::from_millis(100), agent_stdin.read_line(&mut peek))
                .await;
        assert!(
            blocked.is_err(),
            "second caller must wait for the lock; saw: {peek}"
        );

        reply_with_stop(&mut agent_stdout, first_id, "end_turn").await;
        first.await.unwrap().unwrap();
        let first_evt = rx.recv().await.unwrap().unwrap();
        assert!(first_evt.is_result());

        let second_req = read_request(&mut agent_stdin).await;
        assert_eq!(second_req["params"]["prompt"][0]["text"], "second");
        let second_id = second_req["id"].clone();
        reply_with_stop(&mut agent_stdout, second_id, "end_turn").await;
        second.await.unwrap().unwrap();
    }

    async fn spawn_prompt(
        client: &AcpClient,
        cancel: &PromptCancel,
        tx: &mpsc::Sender<
            Result<
                cadencr_agent_api::adapter::RuntimeEvent,
                cadencr_agent_api::adapter::RuntimeError,
            >,
        >,
    ) -> tokio::task::JoinHandle<
        Result<Option<PromptReply>, cadencr_agent_api::adapter::RuntimeError>,
    > {
        let (client, cancel, tx) = (client.clone(), cancel.clone(), tx.clone());
        tokio::spawn(async move {
            request_prompt_with_cancel(&client, json!({"sessionId": "s-1"}), &cancel, &tx).await
        })
    }

    #[tokio::test]
    async fn stop_waits_for_the_agents_cancelled_response_instead_of_killing() {
        // Regression: the process used to be shut down 150 ms after Stop.
        assert!(DEFAULT_CANCEL_GRACE >= Duration::from_secs(10));
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let cancel = PromptCancel::new();
        let (tx, mut rx) = mpsc::channel(4);
        let prompt = spawn_prompt(&client, &cancel, &tx).await;
        let request = read_request(&mut agent_stdin).await;
        cancel.cancel_current_turn();
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(
            !prompt.is_finished(),
            "Stop must wait for the agent to unwind"
        );
        reply_with_stop(&mut agent_stdout, request["id"].clone(), "cancelled").await;
        let response = prompt
            .await
            .unwrap()
            .expect("cancelled turn settles")
            .expect("native cancellation response")
            .body
            .unwrap();
        assert_eq!(response["stopReason"], "cancelled");
        assert!(response.get("cadencrSynthetic").is_none());
        assert!(rx.try_recv().is_err(), "no escalation error");
        // The process (here: the transport) survived the Stop.
        let follow_up = tokio::spawn({
            let client = client.clone();
            async move {
                client
                    .request_with_timeout("ping", json!({}), Duration::from_secs(2))
                    .await
            }
        });
        let ping = read_request(&mut agent_stdin).await;
        reply_with_stop(&mut agent_stdout, ping["id"].clone(), "end_turn").await;
        assert!(follow_up.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn unresponsive_stop_escalates_visibly_after_the_grace() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let cancel = PromptCancel::new().with_cancel_grace(Duration::from_millis(100));
        let (tx, mut rx) = mpsc::channel(4);
        let prompt = spawn_prompt(&client, &cancel, &tx).await;
        read_request(&mut agent_stdin).await;
        cancel.cancel_current_turn();
        let reply = tokio::time::timeout(Duration::from_secs(5), prompt)
            .await
            .expect("escalation settles the turn")
            .unwrap()
            .unwrap();
        assert!(
            reply.is_none(),
            "callers must not fence or finalize a killed agent"
        );
        let error = rx.recv().await.unwrap().expect_err("visible escalation");
        assert!(error.is_stop_escalation(), "{error:?}");
        assert!(error.to_string().contains("did not stop"), "{error}");
        let mut eof = String::new();
        let read = tokio::time::timeout(Duration::from_secs(2), agent_stdin.read_line(&mut eof))
            .await
            .expect("transport must be shut down")
            .unwrap();
        assert_eq!(read, 0);
    }

    #[tokio::test]
    async fn escalation_kills_before_waiting_on_a_full_runtime_channel() {
        let (client, _agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        let cancel = PromptCancel::new().with_cancel_grace(Duration::from_millis(100));
        let (tx, mut rx) = mpsc::channel(1);
        tx.send(Ok(super::message_start_for(Some("s-1"), None)))
            .await
            .unwrap();
        let prompt = spawn_prompt(&client, &cancel, &tx).await;
        read_request(&mut agent_stdin).await;
        cancel.cancel_current_turn();
        // Nobody drains the channel yet: the kill must not wait for it.
        let mut eof = String::new();
        let read = tokio::time::timeout(Duration::from_secs(2), agent_stdin.read_line(&mut eof))
            .await
            .expect("a full channel must not delay the kill")
            .unwrap();
        assert_eq!(read, 0);
        assert!(rx.recv().await.unwrap().is_ok(), "earlier event first");
        let error = rx.recv().await.unwrap().expect_err("visible escalation");
        assert!(error.is_stop_escalation(), "{error:?}");
        let reply = tokio::time::timeout(Duration::from_secs(5), prompt)
            .await
            .expect("escalation settles the turn")
            .unwrap()
            .unwrap();
        assert!(reply.is_none());
    }

    #[tokio::test]
    async fn barrier_fails_fast_without_an_event_loop() {
        for subscribed in [false, true] {
            let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
            let receiver = subscribed.then(|| client.subscribe_reliable());
            let cancel = PromptCancel::new();
            let (tx, _rx) = mpsc::channel(4);
            let prompt = spawn_prompt(&client, &cancel, &tx).await;
            let request = read_request(&mut agent_stdin).await;
            reply_with_stop(&mut agent_stdout, request["id"].clone(), "end_turn").await;
            let reply = prompt.await.unwrap().unwrap().unwrap();
            drop(receiver);
            let error = tokio::time::timeout(
                Duration::from_secs(1),
                reply.after_prior_events(&client, &cancel, &tx),
            )
            .await
            .expect("a missing or dropped loop releases the waiter")
            .expect_err("barrier was never reached");
            assert!(error.to_string().contains("stopped before turn completion"));
        }
    }

    #[tokio::test]
    async fn ordered_escalates_when_event_loop_never_reaches_barrier() {
        let (client, mut agent_stdout, mut agent_stdin) = build_in_memory_client().await;
        // Keep the reliable event receiver open without acknowledging barriers,
        // simulating a blocked event loop (e.g. full runtime channel).
        let _stalled_event_loop = client.subscribe_reliable();
        let cancel = PromptCancel::new().with_cancel_grace(Duration::from_millis(80));
        let (tx, mut rx) = mpsc::channel(4);
        let prompt = spawn_prompt(&client, &cancel, &tx).await;
        let request = read_request(&mut agent_stdin).await;
        reply_with_stop(&mut agent_stdout, request["id"].clone(), "cancelled").await;
        let reply = prompt.await.unwrap().unwrap().unwrap();

        cancel.cancel_current_turn();
        let error =
            tokio::time::timeout(Duration::from_secs(2), reply.ordered(&client, &cancel, &tx))
                .await
                .expect("cancel grace must unblock a stalled event barrier")
                .expect_err("escalation returns stop_escalated error");
        assert!(error.is_stop_escalation(), "{error:?}");
        let stream_err = rx.recv().await.unwrap().expect_err("visible escalation");
        assert!(stream_err.is_stop_escalation(), "{stream_err:?}");
    }
}
