//! A result can outlive its turn. Freeze the recipients and transcript boundary
//! before advertising idle, but only claim a wait when actually delivering it.
//! Machines following the conversation (`mesh_peer_reply_waits`) wait for the
//! same settled turn as local requesters.
use super::text::{reply_body, REPLY_TEXT_BYTES};
use super::{
    claim_and_deliver, load_armed_waits, take_over, unreported, ReplyOutcome, ReplyWait, TurnEnd,
};
use crate::app_state::AppState;
use crate::domain::mcp::control::mesh_follow::{any_armed, end_turn, PeerTurnEnd};
use crate::domain::mcp::message_queries::{
    latest_assistant_text_through, recent_assistant_texts, RecentText,
};
use crate::error::AppError;

#[derive(Debug)]
pub(crate) struct TurnReplies {
    responder: i64,
    waits: Vec<ReplyWait>,
    /// Another machine waits for this turn end too.
    peers: bool,
    through: Option<i64>,
}

pub(crate) enum Waiting {
    Timeout,
    NewPrompt,
    Closed,
}

impl Waiting {
    fn reason(&self) -> &'static str {
        match self {
            Self::Timeout => "The child is still waiting for background work after two hours.",
            Self::NewPrompt => {
                "A new prompt started while the child was waiting for background work."
            }
            Self::Closed => "The runtime closed while the child was waiting for background work.",
        }
    }
}

impl TurnReplies {
    pub(crate) async fn capture(pool: &sqlx::SqlitePool, responder: i64) -> Result<Self, AppError> {
        let waits = load_armed_waits(pool, responder).await?;
        let peers = any_armed(pool, responder).await?;
        let through = if waits.is_empty() && !peers {
            None
        } else {
            sqlx::query_scalar("SELECT MAX(id) FROM agent_messages WHERE session_id = ?")
                .bind(responder)
                .fetch_one(pool)
                .await?
        };
        Ok(Self {
            responder,
            waits,
            peers,
            through,
        })
    }

    pub(crate) fn boundary(&self) -> Option<i64> {
        self.through
    }

    pub(crate) async fn failed(self, state: &AppState, reason: &str) -> Result<(), AppError> {
        let peers = self.end_peer_turn(state, PeerTurnEnd::Failed(reason)).await;
        let lead = take_over(state, self.responder, TurnEnd::Failed(reason.into())).await?;
        self.deliver(state, lead, |_| (ReplyOutcome::Failed, reason.to_string()))
            .await
            .and(peers)
    }

    /// Machines following this conversation hear of it even when a local
    /// delivery fails.
    async fn end_peer_turn(&self, state: &AppState, end: PeerTurnEnd<'_>) -> Result<(), AppError> {
        if !self.peers {
            return Ok(());
        }
        end_turn(state, self.responder, end).await
    }

    pub(crate) async fn complete(self, state: &AppState) -> Result<(), AppError> {
        self.send(state, None).await
    }

    pub(crate) async fn waiting(self, state: &AppState, reason: Waiting) -> Result<(), AppError> {
        self.send(state, Some(reason)).await
    }

    /// Every requester's answer is each text the agent wrote for its
    /// request, through the boundary: the turns a deferred answer waited on
    /// included.
    async fn send(self, state: &AppState, waiting: Option<Waiting>) -> Result<(), AppError> {
        let peers = match &waiting {
            // The follower's wire has no partial status yet: it gets the
            // reason, which says no further reply is scheduled.
            Some(reason) => {
                self.end_peer_turn(state, PeerTurnEnd::Failed(reason.reason()))
                    .await
            }
            None => self.end_peer_turn(state, PeerTurnEnd::Completed).await,
        };
        // A steer continues a merge follow. Failing it here would consume
        // the lead's new request before the child has even answered it.
        let lead = match &waiting {
            Some(Waiting::NewPrompt) => {
                sqlx::query_scalar(
                    "SELECT requester_session_id FROM agent_spawn_merge_follows
                 WHERE responder_session_id = ? AND status IN ('working', 'landing')",
                )
                .bind(self.responder)
                .fetch_optional(&state.read_pool)
                .await?
            }
            Some(reason) => {
                take_over(
                    state,
                    self.responder,
                    TurnEnd::Failed(reason.reason().into()),
                )
                .await?
            }
            None => take_over(state, self.responder, TurnEnd::Completed).await?,
        };
        let texts = self.texts(&state.read_pool).await?;
        self.deliver(state, lead, |wait| {
            let body = match wait.answers_after() {
                Some(after) => reply_body(texts.iter().filter(|text| text.id > after)),
                None => reply_body(texts.last().into_iter()),
            };
            match (&waiting, body) {
                (Some(reason), body) => (ReplyOutcome::Waiting, format!(
                    "{} This is a partial update. No further reply is scheduled for this request.\n{}",
                    reason.reason(), body.unwrap_or_default()
                )),
                (None, Some(body)) => (ReplyOutcome::Completed, body),
                (None, None) => (
                    ReplyOutcome::Failed,
                    "The responder completed without a final assistant text response.".to_string(),
                ),
            }
        })
        .await
        .and(peers)
    }

    /// The texts every answer draws on, oldest first: the newest of those
    /// after the earliest request, and the newest one for a request whose
    /// message is gone (it can only be given the last word).
    async fn texts(&self, pool: &sqlx::SqlitePool) -> Result<Vec<RecentText>, AppError> {
        let Some(through) = self.through else {
            return Ok(Vec::new());
        };
        let (known, lost): (Vec<_>, Vec<_>) = self
            .waits
            .iter()
            .map(ReplyWait::answers_after)
            .partition(Option::is_some);
        let mut after = known.into_iter().flatten().min();
        if !lost.is_empty() {
            let latest = latest_assistant_text_through(pool, self.responder, through).await?;
            if let Some((id, _)) = latest {
                after = Some(after.map_or(id - 1, |after| after.min(id - 1)));
            }
        }
        match after {
            Some(after) => {
                Ok(
                    recent_assistant_texts(pool, self.responder, after, through, REPLY_TEXT_BYTES)
                        .await?,
                )
            }
            None => Ok(Vec::new()),
        }
    }

    async fn deliver(
        self,
        state: &AppState,
        lead: Option<i64>,
        report: impl Fn(&ReplyWait) -> (ReplyOutcome, String),
    ) -> Result<(), AppError> {
        let mut first_error = None;
        for wait in unreported(self.waits, lead) {
            let (outcome, body) = report(&wait);
            if let Err(error) = claim_and_deliver(state, &wait, outcome, &body).await {
                first_error.get_or_insert(error);
            }
        }
        first_error.map_or(Ok(()), Err)
    }
}
