use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// Messages sent to the agent before the follow-up hands back.
pub const MAX_ATTEMPTS: i64 = 3;

/// Where a follow-up stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum PrAutopilotState {
    /// Nothing to do but wait for the forge.
    Watching,
    /// The checks are red, and something keeps the agent from being sent.
    Waiting,
    /// The agent is on it.
    Fixing,
    /// The user can merge.
    Ready,
    /// The user has to look: nothing more happens until they do.
    HandedOver,
}

/// Why it stands there. Which reasons go with which state is up to `decide`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum PrAutopilotReason {
    // Watching.
    ChecksRunning,
    /// One failed, the others are not done.
    ChecksFinishing,
    NoChecks,
    Draft,
    Approval,
    /// Changes were requested, or review threads are open.
    Review,
    Conflicts,
    Behind,
    /// The forge refuses the merge; `detail` has its words.
    Blocked,
    /// The forge did not answer; `detail` says why.
    ForgeUnavailable,
    // Waiting, or an attempt under way.
    AgentBusy,
    AgentAsks,
    QueuedMessages,
    UserTyping,
    OtherBranch,
    UnpushedCommits,
    UsageLimit,
    // Handed over.
    AttemptsExhausted,
    NoPush,
    UserStopped,
    TurnFailed,
    LaunchFailed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    pub state: PrAutopilotState,
    pub reason: Option<PrAutopilotReason>,
    pub detail: Option<String>,
}

impl Status {
    pub fn of(state: PrAutopilotState, reason: PrAutopilotReason) -> Self {
        Self {
            state,
            reason: Some(reason),
            detail: None,
        }
    }

    pub fn watching(reason: PrAutopilotReason) -> Self {
        Self::of(PrAutopilotState::Watching, reason)
    }

    pub fn waiting(reason: PrAutopilotReason) -> Self {
        Self::of(PrAutopilotState::Waiting, reason)
    }

    pub fn handed_over(reason: PrAutopilotReason) -> Self {
        Self::of(PrAutopilotState::HandedOver, reason)
    }

    pub fn plain(state: PrAutopilotState) -> Self {
        Self {
            state,
            reason: None,
            detail: None,
        }
    }

    pub fn with_detail(self, detail: impl Into<String>) -> Self {
        Self {
            detail: Some(detail.into()),
            ..self
        }
    }
}

/// The follow-up of a conversation's pull request, as clients show it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PrAutopilot {
    pub feature_id: i64,
    pub pr_number: i64,
    /// The only branch the agent is allowed to push to.
    pub branch: String,
    pub state: PrAutopilotState,
    pub reason: Option<PrAutopilotReason>,
    /// The forge's or the agent's own words, when there are some.
    pub detail: Option<String>,
    /// Messages sent to the agent since the checks were last green.
    pub attempts: i64,
    pub max_attempts: i64,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct EnablePrAutopilotRequest {
    pub pr_number: u64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PrAutopilotStopped {
    pub stopped: bool,
}

/// What the user is told besides the change itself, once.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PrAutopilotNotice {
    Ready,
    HandedOver,
}

/// A follow-up changed; clients read again what they show of it.
#[derive(Debug, Clone, Serialize)]
pub struct PrAutopilotEvent {
    pub feature_id: i64,
    pub pr_number: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<PrAutopilotNotice>,
}
