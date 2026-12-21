//! Order prompt responses against the event stream and bound Stop escalation.

use cadencr_acp::runtime::turn_lifecycle::PromptCancel;
use cadencr_acp::types::AcpEventBarrier;
use cadencr_acp::{AcpClient, AcpError};
use cadencr_agent_api::adapter::{RuntimeError, RuntimeEvent};
use serde_json::Value;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};

pub(super) struct PromptReply {
    pub(super) body: Result<Value, RuntimeError>,
    fence_reached: oneshot::Receiver<()>,
    resume_updates: oneshot::Sender<()>,
    start_epoch: u64,
}

impl PromptReply {
    /// Wait for events ahead of the wire response while honoring Stop
    /// escalation if the event loop is blocked and never reaches the barrier.
    pub(super) async fn after_prior_events(
        self,
        client: &AcpClient,
        prompt_cancel: &PromptCancel,
        tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    ) -> Result<(Value, oneshot::Sender<()>), RuntimeError> {
        let (body, resumed) = self.ordered(client, prompt_cancel, tx).await?;
        Ok((body?, resumed))
    }

    pub(super) async fn ordered(
        self,
        client: &AcpClient,
        prompt_cancel: &PromptCancel,
        tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    ) -> Result<(Result<Value, RuntimeError>, oneshot::Sender<()>), RuntimeError> {
        let reached = await_with_cancel_grace(
            self.fence_reached,
            self.start_epoch,
            client,
            prompt_cancel,
            tx,
        )
        .await?;
        reached.map_err(|_| RuntimeError::new("ACP event loop stopped before turn completion"))?;
        Ok((self.body, self.resume_updates))
    }
}

/// Send `session/prompt` and wait for its response without a wall-clock cap:
/// it settles when the agent answers or the transport closes. A cancel is a
/// protocol state — the caller already sent `session/cancel`, and the agent
/// should answer with stop reason `cancelled`. Only when it does not settle
/// within the cancel grace is the process terminated, visibly.
pub(super) async fn request_prompt_with_cancel(
    client: &AcpClient,
    params: Value,
    prompt_cancel: &PromptCancel,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) -> Result<Option<PromptReply>, RuntimeError> {
    let epoch = prompt_cancel.begin_prompt();
    match request_registered_prompt(client, params, prompt_cancel, tx, epoch, || {}).await {
        Err(error) if error.is_stop_escalation() => Ok(None),
        reply => reply.map(Some),
    }
}

pub(super) async fn request_registered_prompt(
    client: &AcpClient,
    params: Value,
    prompt_cancel: &PromptCancel,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
    start_epoch: u64,
    submitted: impl FnOnce() + Send,
) -> Result<PromptReply, RuntimeError> {
    let (resume_updates, paused) = oneshot::channel();
    let (barrier, fence_reached) = AcpEventBarrier::new(Some(paused));
    let prompt = client.request_prompt_with_event_barrier(params, barrier, submitted);
    let body = await_with_cancel_grace(prompt, start_epoch, client, prompt_cancel, tx)
        .await?
        .map_err(|error| RuntimeError::new(format!("session/prompt failed: {error}")))?;
    Ok(PromptReply {
        body: body.map_err(|error| {
            let message = format!("session/prompt failed: {error}");
            if matches!(error, AcpError::ConnectionClosed(_)) {
                RuntimeError::new(message)
            } else {
                RuntimeError::request_rejected(message)
            }
        }),
        fence_reached,
        resume_updates,
        start_epoch,
    })
}

async fn await_with_cancel_grace<T>(
    fut: impl std::future::Future<Output = T>,
    start_epoch: u64,
    client: &AcpClient,
    prompt_cancel: &PromptCancel,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) -> Result<T, RuntimeError> {
    tokio::pin!(fut);
    tokio::select! {
        biased;
        result = &mut fut => Ok(result),
        _ = prompt_cancel.wait_for_cancel_after(start_epoch) => {
            match tokio::time::timeout(prompt_cancel.grace(), &mut fut).await {
                Ok(result) => Ok(result),
                Err(_) => {
                    if prompt_cancel.claim_escalation() {
                        escalate_unresponsive_cancel(client, prompt_cancel.grace(), tx).await;
                    }
                    Err(RuntimeError::stop_escalated(unresponsive_cancel_message(
                        prompt_cancel.grace(),
                    )))
                }
            }
        }
    }
}

async fn escalate_unresponsive_cancel(
    client: &AcpClient,
    grace: Duration,
    tx: &mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
) {
    let message = unresponsive_cancel_message(grace);
    tracing::warn!(grace_ms = grace.as_millis() as u64, "{message}");
    // The kill must never wait on the runtime channel: `queue_stop_escalation`
    // is non-blocking so `try_send` lands ahead of process exit when room
    // exists, and a full channel never delays `client.shutdown()`.
    super::session::queue_stop_escalation(tx, message);
    client.shutdown().await;
}

fn unresponsive_cancel_message(grace: Duration) -> String {
    format!(
        "The agent did not stop within {}s after Stop; its ACP process was terminated.",
        grace.as_secs_f32()
    )
}
