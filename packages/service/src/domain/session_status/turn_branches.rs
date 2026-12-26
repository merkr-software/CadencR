//! Tell `git` when a turn ended, so it links the branches its agent checked out.
//!
//! Follows the live status stream: the single, provider-neutral source of
//! "a turn started" / "a turn ended".

use std::collections::HashMap;

use tokio::sync::broadcast::error::RecvError;

use super::AgentStatus;
use crate::domain::conversations::state::ConversationsContext;
use crate::domain::git::linked_branches::link_turn_checkouts;

struct OpenTurn {
    feature_id: i64,
    started_at_ms: i64,
}

pub fn spawn(state: ConversationsContext) {
    tokio::spawn(async move {
        let mut events = state.session_status_tx.subscribe();
        let mut open = HashMap::<i64, OpenTurn>::new();
        loop {
            let event = match events.recv().await {
                Ok(event) => event,
                // A missed transition only costs the attribution of one turn.
                // Forget the open turns too: one whose end was skipped would
                // otherwise stretch the next turn's window back to its start.
                Err(RecvError::Lagged(skipped)) => {
                    tracing::warn!(skipped, "linked branches: status events lagged");
                    open.clear();
                    continue;
                }
                Err(RecvError::Closed) => return,
            };
            match event.status {
                AgentStatus::Agent => {
                    let turn = OpenTurn {
                        feature_id: event.feature_id,
                        started_at_ms: event
                            .clock
                            .turn_started_at_ms
                            .unwrap_or_else(|| chrono::Utc::now().timestamp_millis()),
                    };
                    // The turn's own start is authoritative. Without one, keep
                    // the earliest: a respawn mid-turn re-announces the turn
                    // without starting a new one.
                    if event.clock.turn_started_at_ms.is_some() {
                        open.insert(event.session_id, turn);
                    } else {
                        open.entry(event.session_id).or_insert(turn);
                    }
                }
                // A gate pauses the turn; it has not ended.
                AgentStatus::Question => {}
                AgentStatus::Idle => {
                    if let Some(turn) = open.remove(&event.session_id) {
                        let state = state.clone();
                        tokio::spawn(async move {
                            if let Err(error) = link_turn_checkouts(
                                &state.projects.git,
                                turn.feature_id,
                                turn.started_at_ms,
                            )
                            .await
                            {
                                tracing::warn!(
                                    feature_id = turn.feature_id,
                                    %error,
                                    "linked branches: reading the turn's checkouts failed"
                                );
                            }
                        });
                    }
                }
            }
        }
    });
}
