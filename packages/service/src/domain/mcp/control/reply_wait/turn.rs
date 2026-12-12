//! A result can outlive its turn. Freeze the recipients and transcript boundary
//! before advertising idle, but only claim a wait when actually delivering it.
use super::{
    claim_and_deliver, load_armed_waits, take_over, unreported, ReplyOutcome, ReplyWait, TurnEnd,
};
use crate::app_state::AppState;
use crate::domain::mcp::message_queries::latest_assistant_text_through;
use crate::error::AppError;

#[derive(Debug)]
pub(crate) struct TurnReplies {
    responder: i64,
    waits: Vec<ReplyWait>,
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
        let through = if waits.is_empty() {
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
            through,
        })
    }

    pub(crate) fn boundary(&self) -> Option<i64> {
        self.through
    }

    pub(crate) async fn failed(self, state: &AppState, reason: &str) -> Result<(), AppError> {
        let lead = take_over(state, self.responder, TurnEnd::Failed(reason.into())).await?;
        self.deliver(state, lead, |_| (ReplyOutcome::Failed, reason.to_string()))
            .await
    }

    pub(crate) async fn complete(self, state: &AppState, after: i64) -> Result<(), AppError> {
        self.send(state, after, None).await
    }

    pub(crate) async fn waiting(self, state: &AppState, reason: Waiting) -> Result<(), AppError> {
        self.send(state, 0, Some(reason)).await
    }

    async fn send(
        self,
        state: &AppState,
        after: i64,
        waiting: Option<Waiting>,
    ) -> Result<(), AppError> {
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
        let latest = match self.through {
            Some(id) => latest_assistant_text_through(&state.read_pool, self.responder, id).await?,
            None => None,
        };
        self.deliver(state, lead, |wait| {
            let from = after.max(wait.request_message_id.unwrap_or(0));
            let text = latest.as_ref().filter(|(id, _)| *id > from).map(|(_, text)| text);
            match (&waiting, text) {
                (Some(reason), text) => (ReplyOutcome::Waiting, format!(
                    "{} This is a partial update. No further reply is scheduled for this request.\n{}",
                    reason.reason(), text.map_or("", String::as_str)
                )),
                (None, Some(text)) => (ReplyOutcome::Completed, text.clone()),
                (None, None) => (
                    ReplyOutcome::Failed,
                    "The responder completed without a final assistant text response.".to_string(),
                ),
            }
        }).await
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
