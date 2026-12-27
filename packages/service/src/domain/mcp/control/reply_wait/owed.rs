//! The answer a finished turn owes, as the conversations domain settles it.

use async_trait::async_trait;

use super::turn::TurnReplies;
use crate::domain::mcp::state::McpControlContext;
use crate::error::AppError;
use cadencr_conversations::host::{OwedReplies, Waiting};

/// Who waits for the turn of `responder` that just ended, here or on another
/// machine (see `ConversationsHost::owed_replies`).
pub(crate) async fn owed_replies(
    state: McpControlContext,
    responder: i64,
) -> Result<Box<dyn OwedReplies>, AppError> {
    Ok(Box::new(OwedByTurn {
        replies: TurnReplies::capture(&state.write_pool, responder).await?,
        state,
    }))
}

/// The replies of one finished turn, with the domains that deliver them.
struct OwedByTurn {
    replies: TurnReplies,
    state: McpControlContext,
}

impl std::fmt::Debug for OwedByTurn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.replies.fmt(f)
    }
}

#[async_trait]
impl OwedReplies for OwedByTurn {
    fn is_awaited(&self) -> bool {
        self.replies.is_awaited()
    }

    async fn complete(self: Box<Self>) -> Result<(), AppError> {
        self.replies.complete(&self.state).await
    }

    async fn failed(self: Box<Self>, reason: &str) -> Result<(), AppError> {
        self.replies.failed(&self.state, reason).await
    }

    async fn waiting(self: Box<Self>, reason: Waiting) -> Result<(), AppError> {
        self.replies.waiting(&self.state, reason).await
    }
}
