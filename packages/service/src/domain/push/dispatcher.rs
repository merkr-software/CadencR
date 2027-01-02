//! Background task that turns session-status transitions into Web Push.
//!
//! It subscribes to the same broadcast the WebSocket consumes and fires a push
//! on the two transitions the frontend already notifies on — agent finished
//! (`Agent → Idle`) and agent needs input (`→ Question`) — but ONLY to remote
//! devices that don't currently hold a live socket. A foregrounded tab keeps its
//! WebSocket, so it gets the live/in-app path and is skipped here; a
//! backgrounded, locked, or closed PWA has dropped its socket and gets the push.

use std::collections::HashMap;

use tokio::sync::broadcast::error::RecvError;

use super::{is_gone, repo};
use crate::app_state::AppState;
use crate::domain::pr_autopilot::models::PrAutopilotNotice;
use crate::domain::session_status::AgentStatus;
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PushKind {
    Completed,
    NeedsInput,
}

impl PushKind {
    /// Status emoji prefixed to the notification title (`<emoji> | <feature>`).
    fn emoji(self) -> &'static str {
        match self {
            PushKind::Completed => "🟢",
            PushKind::NeedsInput => "🟠",
        }
    }
}

/// Run until the broadcast channel closes (process shutdown). Spawned once at
/// startup; cheap when no push subscriptions exist (one DB read per relevant
/// transition, which only fire at turn end / question — never mid-stream).
pub async fn run(state: AppState) {
    let mut rx = state.conversations.session_status_tx.subscribe();
    // Last status seen per session, so we can detect the prev→next transition
    // (the broadcast carries only the new status). Mirrors the frontend's
    // `notifyTransition` rule.
    let mut prev: HashMap<i64, AgentStatus> = HashMap::new();

    loop {
        let event = match rx.recv().await {
            Ok(event) => event,
            // Lagged: we dropped some events under load. Status is self-healing
            // (the next transition re-establishes prev), so just keep going.
            Err(RecvError::Lagged(n)) => {
                tracing::warn!(
                    skipped = n,
                    "push dispatcher lagged behind status broadcast"
                );
                continue;
            }
            Err(RecvError::Closed) => break,
        };

        let previous = prev.insert(event.session_id, event.status);
        let Some(kind) = classify(previous, event.status) else {
            continue;
        };
        if let Err(err) = dispatch(&state, event.feature_id, kind, None).await {
            tracing::warn!(%err, feature_id = event.feature_id, "failed to dispatch push");
        }
    }
}

/// The same for what an agent looking after a pull request has to say.
pub async fn run_pr_autopilot(state: AppState) {
    let mut rx = state.schedules.pr_autopilots.subscribe();
    loop {
        let event = match rx.recv().await {
            Ok(event) => event,
            Err(RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "push dispatcher lagged behind pull requests");
                continue;
            }
            Err(RecvError::Closed) => break,
        };
        let Some(notice) = event.notice else {
            continue;
        };
        let (kind, body) = pr_autopilot_push(notice, event.pr_number);
        if let Err(err) = dispatch(&state, event.feature_id, kind, Some(body)).await {
            tracing::warn!(%err, feature_id = event.feature_id, "failed to dispatch push");
        }
    }
}

fn pr_autopilot_push(notice: PrAutopilotNotice, pr_number: i64) -> (PushKind, String) {
    match notice {
        PrAutopilotNotice::Ready => (
            PushKind::Completed,
            format!("#{pr_number} is ready to merge."),
        ),
        PrAutopilotNotice::HandedOver => (
            PushKind::NeedsInput,
            format!("#{pr_number} needs you: its checks still fail."),
        ),
    }
}

/// Map a prev→next status pair to a push, matching the frontend exactly:
/// needs-input on entering Question (from anything but Question), completed on
/// Agent→Idle.
fn classify(prev: Option<AgentStatus>, next: AgentStatus) -> Option<PushKind> {
    match next {
        AgentStatus::Question if prev != Some(AgentStatus::Question) => Some(PushKind::NeedsInput),
        AgentStatus::Idle if prev == Some(AgentStatus::Agent) => Some(PushKind::Completed),
        _ => None,
    }
}

/// `body` defaults to the start of the agent's latest reply.
async fn dispatch(
    state: &AppState,
    feature_id: i64,
    kind: PushKind,
    body: Option<String>,
) -> Result<(), AppError> {
    let subs = repo::list_active_subscriptions(&state.read_pool).await?;
    if subs.is_empty() {
        return Ok(());
    }
    let connected = state.mesh.remote.live().connected_device_ids();
    let targets: Vec<_> = subs
        .into_iter()
        .filter(|sub| !connected.contains(&sub.device_id))
        .collect();
    if targets.is_empty() {
        return Ok(());
    }

    let Some(feature) =
        crate::domain::features::repository::get_by_id(&state.read_pool, feature_id).await?
    else {
        return Ok(());
    };
    // Fall back to the feature title when there's no reply text yet (shared
    // with the desktop path).
    let body = match body {
        Some(body) => Some(body),
        None => {
            crate::domain::sessions::repository::latest_assistant_preview(
                &state.read_pool,
                feature_id,
            )
            .await?
        }
    };
    // Title format `<emoji> | <feature title>` is mirrored on the desktop
    // (Electron-native) path in `notify-agent-done.ts` (`statusEmoji`); keep
    // the two in sync.
    let payload = serde_json::json!({
        "title": format!("{} | {}", kind.emoji(), feature.title),
        "body": body.unwrap_or(feature.title),
        "feature_id": feature_id,
        "project_id": feature.project_id,
    });
    let bytes = serde_json::to_vec(&payload)
        .map_err(|e| AppError::internal(format!("serialize push payload: {e}")))?;

    for sub in targets {
        if let Err(err) = state.push.send(&sub, &bytes).await {
            if is_gone(&err) {
                // The browser dropped this subscription — prune it so we stop
                // retrying a dead endpoint.
                if let Err(del) =
                    repo::delete_subscription_by_endpoint(&state.write_pool, &sub.endpoint).await
                {
                    tracing::warn!(%del, "failed to prune gone push subscription");
                }
            } else {
                tracing::warn!(%err, device_id = sub.device_id, "web push send failed");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_matches_frontend_rules() {
        // Needs-input: entering Question from idle/agent/none.
        assert!(matches!(
            classify(Some(AgentStatus::Agent), AgentStatus::Question),
            Some(PushKind::NeedsInput)
        ));
        assert!(matches!(
            classify(None, AgentStatus::Question),
            Some(PushKind::NeedsInput)
        ));
        // Already in Question (e.g. permission → question kind change) — no repeat.
        assert!(classify(Some(AgentStatus::Question), AgentStatus::Question).is_none());

        // Completed only on Agent → Idle.
        assert!(matches!(
            classify(Some(AgentStatus::Agent), AgentStatus::Idle),
            Some(PushKind::Completed)
        ));
        // Idle from question (gate answered, not a completion) — no push.
        assert!(classify(Some(AgentStatus::Question), AgentStatus::Idle).is_none());
        // Idle from nothing (snapshot hydrate) — no push.
        assert!(classify(None, AgentStatus::Idle).is_none());

        // Turn start is never a push.
        assert!(classify(Some(AgentStatus::Idle), AgentStatus::Agent).is_none());
    }

    #[test]
    fn a_pull_request_push_says_what_is_left_to_the_user() {
        let ready = pr_autopilot_push(PrAutopilotNotice::Ready, 7);
        assert_eq!(ready, (PushKind::Completed, "#7 is ready to merge.".into()));
        let handed = pr_autopilot_push(PrAutopilotNotice::HandedOver, 7);
        assert_eq!(handed.0, PushKind::NeedsInput);
    }
}
