//! A result can outlive its turn. Freeze the recipients and transcript boundary
//! before advertising idle, but only claim a wait when actually delivering it.
//! Machines following the conversation (`mesh_peer_reply_waits`) wait for the
//! same settled turn as local requesters: theirs are frozen with the local
//! ones, and get the same answer, partial updates included.
use super::text::{reply_body, REPLY_TEXT_BYTES};
use super::{
    claim_and_deliver, load_armed_waits, take_over, unreported, ReplyOutcome, ReplyWait, TurnEnd,
};
use crate::domain::mcp::control::mesh_follow::PeerWaits;
use crate::domain::mcp::message_queries::{
    latest_assistant_text_through, recent_assistant_texts, RecentText,
};
use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;
use cadencr_conversations::host::Waiting;

#[derive(Debug)]
pub(crate) struct TurnReplies {
    responder: i64,
    waits: Vec<ReplyWait>,
    /// What other machines wait for of this turn.
    peers: PeerWaits,
    through: Option<i64>,
}

fn waiting_reason(waiting: Waiting) -> &'static str {
    match waiting {
        Waiting::Timeout => "The child is still waiting for background work after two hours.",
        Waiting::NewPrompt => {
            "A new prompt started while the child was waiting for background work."
        }
        Waiting::Closed => "The runtime closed while the child was waiting for background work.",
    }
}

/// The answer to one request, written after the message given when it is
/// known (see `ReplyWait::answers_after`): its outcome and body.
type Report<'a> = dyn Fn(Option<i64>) -> (ReplyOutcome, String) + Sync + 'a;

impl TurnReplies {
    pub(crate) async fn capture(pool: &sqlx::SqlitePool, responder: i64) -> Result<Self, AppError> {
        let waits = load_armed_waits(pool, responder).await?;
        let peers = PeerWaits::capture(pool, responder).await?;
        let through = if waits.is_empty() && peers.is_empty() {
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

    /// Whether anyone, here or on another machine, waits for this turn.
    pub(crate) fn is_awaited(&self) -> bool {
        self.through.is_some()
    }

    pub(crate) async fn failed(
        self,
        state: &McpControlContext,
        reason: &str,
    ) -> Result<(), AppError> {
        let report = |_: Option<i64>| (ReplyOutcome::Failed, reason.to_string());
        let peers = self.end_peers(state, true, &report).await;
        let lead = take_over(state, self.responder, TurnEnd::Failed(reason.into())).await?;
        self.deliver(state, lead, &report).await.and(peers)
    }

    /// Machines following this conversation hear of it before the local
    /// requesters: a local delivery that fails does not keep it from them.
    /// (A transcript that cannot be read fails both: their waits stay armed.)
    async fn end_peers(
        &self,
        state: &McpControlContext,
        failed: bool,
        report: &Report<'_>,
    ) -> Result<(), AppError> {
        self.peers
            .end(state, self.responder, failed, |request| {
                let (outcome, body) = report(Some(request));
                (outcome.envelope_status(), body)
            })
            .await
    }

    pub(crate) async fn complete(self, state: &McpControlContext) -> Result<(), AppError> {
        self.send(state, None).await
    }

    pub(crate) async fn waiting(
        self,
        state: &McpControlContext,
        reason: Waiting,
    ) -> Result<(), AppError> {
        self.send(state, Some(reason)).await
    }

    /// Every requester's answer is each text the agent wrote for its
    /// request, through the boundary: the turns a deferred answer waited on
    /// included.
    async fn send(
        self,
        state: &McpControlContext,
        waiting: Option<Waiting>,
    ) -> Result<(), AppError> {
        let texts = self.texts(&state.read_pool).await?;
        let report = |request: Option<i64>| {
            let body = match request {
                Some(after) => reply_body(texts.iter().filter(|text| text.id > after)),
                None => reply_body(texts.last().into_iter()),
            };
            match (waiting, body) {
                (Some(reason), body) => (ReplyOutcome::Waiting, format!(
                    "{} This is a partial update. No further reply is scheduled for this request.\n{}",
                    waiting_reason(reason), body.unwrap_or_default()
                )),
                (None, Some(body)) => (ReplyOutcome::Completed, body),
                (None, None) => (
                    ReplyOutcome::Failed,
                    "The responder completed without a final assistant text response.".to_string(),
                ),
            }
        };
        let peers = self.end_peers(state, false, &report).await;
        // A steer continues a merge follow. Failing it here would consume
        // the lead's new request before the child has even answered it.
        let lead = match waiting {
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
                    TurnEnd::Failed(waiting_reason(reason).into()),
                )
                .await?
            }
            None => take_over(state, self.responder, TurnEnd::Completed).await?,
        };
        self.deliver(state, lead, &report).await.and(peers)
    }

    /// The texts every answer draws on, oldest first: the newest of those
    /// after the earliest request, and the newest one for a request whose
    /// message is gone (it can only be given the last word).
    async fn texts(&self, pool: &sqlx::SqlitePool) -> Result<Vec<RecentText>, AppError> {
        let Some(through) = self.through else {
            return Ok(Vec::new());
        };
        let requests = self.waits.iter().map(ReplyWait::answers_after);
        let requests = requests.chain(self.peers.answers_after().map(Some));
        let (known, lost): (Vec<_>, Vec<_>) = requests.partition(Option::is_some);
        let mut after = known.into_iter().flatten().min();
        if !lost.is_empty() {
            let latest = latest_assistant_text_through(pool, self.responder, through).await?;
            if let Some(latest) = latest {
                let before = latest.id - 1;
                after = Some(after.map_or(before, |after| after.min(before)));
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
        state: &McpControlContext,
        lead: Option<i64>,
        report: &Report<'_>,
    ) -> Result<(), AppError> {
        let mut first_error = None;
        for wait in unreported(self.waits, lead) {
            let (outcome, body) = report(wait.answers_after());
            if let Err(error) = claim_and_deliver(state, &wait, outcome, &body).await {
                first_error.get_or_insert(error);
            }
        }
        first_error.map_or(Ok(()), Err)
    }
}
