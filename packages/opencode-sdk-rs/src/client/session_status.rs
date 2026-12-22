//! `GET /session/status`: which sessions work, and which of them wait to retry
//! a failed model request. `opencode acp` says nothing about it on the wire.

use std::time::Duration;

use serde_json::Value;

use super::{ensure_success, OpenCodeClient};
use crate::error::SdkError;

/// Polled beside other requests: a server that does not answer must not hold
/// them up.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// A session running a turn. OpenCode forgets it once it is idle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveSession {
    pub session_id: String,
    /// Set between two attempts; an attempt in flight reads as ordinary work.
    pub retry: Option<SessionRetry>,
}

/// A model request OpenCode will send again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRetry {
    pub attempt: u64,
    /// Why the last attempt failed, in the provider's words.
    pub message: String,
}

impl OpenCodeClient {
    /// The sessions of `directory` running a turn; empty when all are idle.
    pub async fn list_active_sessions(
        &self,
        directory: Option<&str>,
    ) -> Result<Vec<ActiveSession>, SdkError> {
        let response = self
            .maybe_scoped_request(
                self.http.get(self.endpoint(&["session", "status"])?),
                directory,
            )
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await?;
        let body = ensure_success(response).await?;
        let statuses = body.as_object().ok_or_else(|| {
            SdkError::Protocol("expected the session statuses to be an object".to_string())
        })?;
        Ok(statuses
            .iter()
            .filter(|(_, status)| status["type"] != "idle")
            .map(|(session_id, status)| ActiveSession {
                session_id: session_id.clone(),
                retry: parse_retry(status),
            })
            .collect())
    }
}

fn parse_retry(status: &Value) -> Option<SessionRetry> {
    if status.get("type")?.as_str()? != "retry" {
        return None;
    }
    Some(SessionRetry {
        attempt: status.get("attempt")?.as_u64()?,
        message: status.get("message")?.as_str()?.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;

    use super::super::tests::serve;
    use super::*;

    #[tokio::test]
    async fn working_sessions_are_listed_with_the_retry_they_wait_for() {
        let client = serve(Router::new().route(
            "/session/status",
            get(|| async {
                Json(json!({
                    "ses_busy": { "type": "busy" },
                    "ses_idle": { "type": "idle" },
                    "ses_retry": {
                        "type": "retry",
                        "attempt": 2,
                        "message": "Rate limit reached for gpt-x.",
                        "next": 1798112417774u64
                    }
                }))
            }),
        ))
        .await;

        assert_eq!(
            client.list_active_sessions(Some("/repo")).await.unwrap(),
            vec![
                ActiveSession {
                    session_id: "ses_busy".into(),
                    retry: None,
                },
                ActiveSession {
                    session_id: "ses_retry".into(),
                    retry: Some(SessionRetry {
                        attempt: 2,
                        message: "Rate limit reached for gpt-x.".into(),
                    }),
                }
            ]
        );
    }
}
