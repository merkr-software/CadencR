//! The throwaway `opencode acp` that reads a folder's slash-command catalog
//! when no live session feeds it.
//!
//! The probe opens a session to receive the catalog, never prompts it, and
//! removes it before shutting down, so it leaves no empty "New session" in
//! OpenCode's history (1.x; 2.x has no removal path).

use std::path::Path;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::broadcast;
use tokio::time::Instant;

use super::super::acp::{spawn_acp_probe, AcpProbe};
use crate::domain::agents::acp::incoming::AcpNotification;
use crate::domain::agents::acp::runtime::events::parse_available_commands;
use crate::domain::agents::acp::{AcpClient, AcpEvent};
use crate::domain::agents::adapter::{RuntimeError, RuntimeSlashCommand};

/// Upper bound on the time we'll wait for opencode to spawn,
/// handshake, and push its first `available_commands_update`. Generous
/// because the first probe on a cold-cached binary is the slow case;
/// follow-up probes (single-flight + cached snapshot) won't pay this.
/// Removing the session comes after it, bounded by OpenCode's own request
/// timeout.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(8);
pub(super) const PROBE_LOG_PREFIX: &str = "opencode ACP /command probe";

pub(super) async fn run_probe(cwd: &str) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let timed_out = || {
        RuntimeError::new(format!(
            "{PROBE_LOG_PREFIX}: timed out after {PROBE_TIMEOUT:?}"
        ))
    };
    let probe = tokio::time::timeout_at(deadline, spawn_probe(cwd))
        .await
        .map_err(|_| timed_out())??;
    // Subscribe BEFORE the handshake so the broadcast doesn't lose the
    // first `available_commands_update` that arrives during/right after
    // `session/new`.
    let mut events = probe.client.subscribe();
    let session_id = match tokio::time::timeout_at(deadline, handshake(&probe.client, cwd)).await {
        Ok(Ok(session_id)) => session_id,
        Ok(Err(error)) => return finish(probe, Err(error)).await,
        Err(_) => return finish(probe, Err(timed_out())).await,
    };
    let catalog = tokio::time::timeout_at(deadline, wait_for_catalog(&mut events))
        .await
        .unwrap_or_else(|_| Err(timed_out()));
    // The session is removed whether the catalog came or not: it exists.
    if let Err(error) = probe.discard_session(&session_id, cwd).await {
        tracing::warn!(%error, session_id, cwd, "{PROBE_LOG_PREFIX}: left its session in OpenCode's history");
    }
    finish(probe, catalog).await
}

async fn spawn_probe(cwd: &str) -> Result<AcpProbe, RuntimeError> {
    spawn_acp_probe(std::ffi::OsStr::new(cwd))
        .await
        .map_err(|e| RuntimeError::new(format!("{PROBE_LOG_PREFIX}: spawn failed: {e}")))
}

/// Stop the subprocess explicitly: dropping the client alone would also
/// reap it, but without waiting for its tasks.
async fn finish(
    probe: AcpProbe,
    result: Result<Vec<RuntimeSlashCommand>, RuntimeError>,
) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
    probe.client.shutdown().await;
    result
}

/// `initialize` then `session/new`; returns the id of the session opened.
async fn handshake(client: &AcpClient, cwd: &str) -> Result<String, RuntimeError> {
    let info = client.client_info().clone();
    client
        .request_with_timeout(
            "initialize",
            serde_json::json!({
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": true, "writeTextFile": true } },
                "clientInfo": { "name": info.name, "title": info.title, "version": info.version }
            }),
            HANDSHAKE_TIMEOUT,
        )
        .await
        .map_err(|e| RuntimeError::new(format!("{PROBE_LOG_PREFIX}: initialize failed: {e}")))?;
    let session = client
        .request_with_timeout(
            "session/new",
            serde_json::json!({
                "cwd": Path::new(cwd).to_string_lossy(),
                "mcpServers": [],
            }),
            HANDSHAKE_TIMEOUT,
        )
        .await
        .map_err(|e| RuntimeError::new(format!("{PROBE_LOG_PREFIX}: session/new failed: {e}")))?;
    session_id(&session)
}

fn session_id(session: &Value) -> Result<String, RuntimeError> {
    session
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| {
            RuntimeError::new(format!(
                "{PROBE_LOG_PREFIX}: session/new answered without a sessionId"
            ))
        })
}

async fn wait_for_catalog(
    events: &mut broadcast::Receiver<AcpEvent>,
) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
    loop {
        match events.recv().await {
            Ok(AcpEvent::Notification(notification)) => {
                let AcpNotification::SessionUpdate { raw: params } = notification else {
                    continue;
                };
                let body = params.get("update").unwrap_or(&params);
                let kind = body.get("sessionUpdate").and_then(Value::as_str);
                if kind == Some("available_commands_update") {
                    return Ok(parse_available_commands(body));
                }
            }
            Ok(AcpEvent::ProcessExited { status, signal }) => {
                return Err(RuntimeError::new(format!(
                    "{PROBE_LOG_PREFIX}: subprocess exited before pushing catalog (status={status:?}, signal={signal:?})"
                )));
            }
            Ok(_) => continue,
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "ACP probe event channel lagged");
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => {
                return Err(RuntimeError::new(format!(
                    "{PROBE_LOG_PREFIX}: event channel closed before catalog arrived"
                )));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_probe_needs_the_session_id_it_must_remove() {
        assert_eq!(
            session_id(&json!({"sessionId": "ses_probe"})).unwrap(),
            "ses_probe"
        );
        for answer in [json!({}), json!({"sessionId": ""}), json!({"sessionId": 7})] {
            let error = session_id(&answer).unwrap_err().to_string();
            assert!(error.contains("without a sessionId"), "{error}");
        }
    }
}
