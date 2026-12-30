//! `thread/sample`: an answer of the model on a thread, outside its history.
//! No turn runs, no notification follows and the thread keeps nothing of it.
//! Experimental; an app-server before 0.164 does not know the method.

use std::time::Duration;

use serde_json::{json, Value};

use crate::client::CodexAppServerClient;
use crate::client_state::SentRequest;
use crate::error::SdkError;

/// A sample on its way, which another request can cancel by its id.
pub struct ThreadSample(SentRequest);

impl ThreadSample {
    pub fn id(&self) -> u64 {
        self.0.id()
    }

    /// The model's text, `None` when it said nothing. An error once canceled.
    pub async fn text(self, timeout: Duration) -> Result<Option<String>, SdkError> {
        let result = self.0.answer(timeout).await?;
        Ok(result
            .get("text")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned))
    }
}

impl CodexAppServerClient {
    /// Ask `prompt` after the persistent thread's turn `after_turn`, refused
    /// when another one came since. The model gets no MCP server.
    pub async fn thread_sample(
        &self,
        thread_id: &str,
        after_turn: &str,
        prompt: &str,
        effort: &str,
    ) -> Result<ThreadSample, SdkError> {
        let params = json!({
            "threadId": thread_id,
            "expectedTurnId": after_turn,
            "prompt": prompt,
            "effort": effort,
            "disableMcp": true,
            // Canceled, the model stops too: an answer nobody reads costs.
            "interruptOnCancel": true,
        });
        self.send_request("thread/sample", params)
            .await
            .map(ThreadSample)
    }

    /// Cancel the sample of that id; one that already ended is left as it is.
    pub async fn thread_sample_cancel(&self, sample: u64) -> Result<(), SdkError> {
        self.request("thread/sample/cancel", json!({ "requestId": sample }))
            .await
            .map(|_| ())
    }
}
