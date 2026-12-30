use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;

use super::config::{RuntimeTokenUsage, RuntimeUsage};
use super::permission::RuntimeSlashCommand;

#[derive(Debug, Clone)]
pub struct RuntimeEvent {
    pub(super) metadata: RuntimeEventMetadata,
    pub(super) kind: RuntimeEventKind,
    /// Lifecycle signal for an out-of-band background agent (Claude Code's
    /// `Agent`/`Task` tool with `run_in_background: true`). Populated only by
    /// adapters that model such agents; `None` for every other event and
    /// provider. The shared stream reader uses it to keep a session "working"
    /// while a launched-and-detached agent is still running, instead of going
    /// idle the moment the launching turn's `Result` arrives (issue #58).
    pub(super) background_agent: Option<BackgroundAgentSignal>,
    /// Number of the runtime's out-of-band background tasks (shell commands,
    /// terminals, agents, monitors) still alive, from a full provider
    /// snapshot. A task outlives the turn that launched it, and closing the
    /// runtime would kill it (and the resume some providers start when it
    /// settles), so the runtime must stay alive until then even though the
    /// session is idle. `None` when the event carries no snapshot.
    pub(super) background_tasks: Option<usize>,
    /// What the same snapshot calls each live task (its description), for
    /// the tasks it names. A restart that stops them tells the agent which.
    pub(super) background_task_labels: Vec<String>,
    /// How many of the runtime's notices that background work settled the
    /// running turn took in: the runtime opens no turn of its own to deliver
    /// those. Claude Code queues one notice per task that ends and either
    /// feeds it to the turn still running or, when none is, resumes the
    /// agent with it. A monitor's event lines are no such notice.
    pub(super) background_notices_taken: usize,
    /// The agent asked the runtime to wake it up later (Claude Code's
    /// `ScheduleWakeup`). The timer lives inside the runtime process, so the
    /// runtime must outlive the delay for the agent to resume on its own.
    pub(super) scheduled_wakeup: Option<ScheduledWakeup>,
    /// Set when this event is a turn-ending `Result` that itself reports
    /// failure (Claude Code: `is_error: true`, e.g. a Bedrock
    /// `error_during_execution`). The turn still ends normally; this carries
    /// the provider's failure detail so the reader can surface it instead of
    /// the turn looking like a clean stop with no output (issue #78). `None`
    /// for a successful result and for every non-result event.
    pub(super) result_error: Option<RuntimeResultError>,
    /// Provider-native token accounting, kept separate from
    /// `metadata.usage` because that field is the current context-window
    /// snapshot rather than consumption.
    pub(super) token_usage: Option<RuntimeTokenUsage>,
    /// Stable provider assistant-message identity, when the adapter exposes
    /// one. History import uses the same identity to correlate replayed usage.
    pub(super) provider_message_id: Option<String>,
    /// Sub-agent facts this event carries (launch configuration, resolved
    /// model, terminal status), keyed by carrier tool_use id. Adapters attach
    /// them to the event that revealed them, or to an `Other` event when the
    /// fact has no transcript block of its own.
    pub(super) subagent_updates: Vec<super::subagent::RuntimeSubagentUpdate>,
}

/// Provider-neutral detail of a turn-ending result that reported failure.
/// `code` is a stable-ish identifier (Claude Code: the upper-cased result
/// subtype, e.g. `ERROR_DURING_EXECUTION`); `message` is the human-readable
/// failure assembled from the provider's `result`/`errors`/`stop_reason`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeResultError {
    pub code: String,
    pub message: String,
}

/// Provider-neutral lifecycle edge for a background (run-in-background) agent.
///
/// `agent_id` is an opaque, per-provider stable handle (Claude Code: the
/// background task's `task_id`). The same id appears on the matching
/// `Started` and `Finished` so the reader can pair them; an unmatched
/// `Finished` (e.g. a sibling task that was never tracked) is a harmless
/// no-op remove.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackgroundAgentSignal {
    /// A background agent began running and is now detached from the turn.
    Started { agent_id: String },
    /// A background agent reached a terminal state (completed/failed/etc).
    Finished { agent_id: String },
}

/// Provider-neutral edge of an agent-scheduled wake-up (a timer held by the
/// runtime process that re-invokes the agent with a new turn).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScheduledWakeup {
    /// The runtime can fire from `earliest_in` through `due_in` (timer rounding).
    /// The scheduling call's id lets a rejection release the hold.
    Scheduled {
        tool_use_id: String,
        earliest_in: std::time::Duration,
        due_in: std::time::Duration,
    },
    /// The agent cancelled its pending wake-up.
    Cancelled,
}

#[derive(Debug, Clone, Default)]
pub struct RuntimeEventMetadata {
    pub session_id: Option<String>,
    pub usage: Option<RuntimeUsage>,
    /// Authoritative context window reported by the provider for this turn
    /// (e.g. from Claude Code's `result.modelUsage[model].contextWindow`).
    /// Populated on turn-complete events; `None` on intermediate events.
    pub context_window: Option<u64>,
    pub raw: Value,
}

#[derive(Debug, Clone)]
pub enum RuntimeEventKind {
    Init(RuntimeInitEvent),
    AssistantMessage {
        message: RuntimeAssistantMessage,
        parent_tool_use_id: Option<String>,
    },
    UserMessage {
        message: RuntimeUserMessage,
        parent_tool_use_id: Option<String>,
    },
    StreamEvent {
        event: RuntimeStreamEvent,
        parent_tool_use_id: Option<String>,
    },
    ToolUseSummary,
    Result,
    /// An unsolicited reply reached a terminal boundary after its prompt had
    /// already completed. Close the stream and queue normally without settling
    /// delivery or accounting for a user prompt a second time.
    DetachedReplyEnded,
    /// Provider surfaced a non-fatal, user-facing error mid-stream — e.g. an
    /// API 5xx the CLI reports as a synthetic assistant message. Unlike
    /// [`RuntimeError`](super::RuntimeError) (a dead transport, which tears the
    /// reader down), the session stays alive and the provider's own `Result`
    /// still ends the turn. This variant only carries the message to persist
    /// and surface so it isn't silently dropped.
    ProviderError {
        message: String,
        code: Option<String>,
        parent_tool_use_id: Option<String>,
    },
    CompactBoundary {
        metadata: Option<RuntimeCompactMetadata>,
    },
    /// Provider-derived signal that a turn has started but should not render
    /// as a transcript block. Used for work that has no initial assistant
    /// message, such as compact-only turns.
    TurnStarted {
        source: RuntimeTurnStartedSource,
    },
    /// Provider-neutral signal that the underlying transport is degraded
    /// (reconnecting, stalled, reconcile-failed) or recovered. Mapped to
    /// the `session.stream_status` WS envelope so the UI can show a
    /// "Reconnecting…" line instead of an infinite silent loader.
    /// Hard failures stay on the existing `RuntimeError` channel.
    StreamStatus(RuntimeStreamStatus),
    /// Live slash-command catalog pushed by the agent (today: the ACP
    /// `available_commands_update` notification). Carries the full
    /// list, not a delta — every push replaces the prior snapshot.
    /// `Arc` so the WS bridge can fan out without cloning the vec
    /// per subscriber.
    SlashCommandsUpdated(Arc<Vec<RuntimeSlashCommand>>),
    /// The limits of the session's account changed: a partial update, merged
    /// into the last reading. It belongs to the account, not the transcript.
    QuotaUpdated(Arc<super::quota::QuotaSnapshot>),
    /// The conversation's goal changed; `None` once it has none.
    GoalUpdated(Option<Arc<super::goal::RuntimeGoal>>),
    /// The provider suggests what the user may want to send next. It comes
    /// after the turn's `Result`, belongs to that turn only, and is never part
    /// of the transcript.
    PromptSuggested {
        text: String,
    },
    /// The current runtime MCP status list is available to publish to viewers.
    McpServersChanged,
    /// Runtime accepted a user prompt for delivery to the provider. The
    /// frontend uses this to clear "not received yet" UI.
    PromptReceived {
        client_message_id: String,
        /// Only the prompt's own response confirmed it: the answer is
        /// already in the transcript, so the receipt marks no starting point.
        answered: bool,
    },
    /// A prompt is about to go to the agent: nothing written before this
    /// answers it, however late the agent confirms it.
    PromptSent {
        client_message_id: String,
    },
    /// The runtime dropped a user prompt it had accepted (a stopped turn
    /// ended before taking it in): it never reached the agent.
    PromptDropped {
        client_message_id: String,
    },
    /// Provider-native usage that is persisted by the accounting path only.
    /// It must not become a transcript block or a context-window update.
    UsageAccounting,
    /// The agent itself switched its mode (ACP `current_mode_update` or a
    /// mode-category `config_option_update`), mapped back to the host mode so
    /// the composer chip follows agent-initiated switches.
    PermissionModeChanged {
        mode: super::config::RuntimePermissionMode,
    },
    /// The provider emitted a message the adapter could not map to any known
    /// shape (Claude Code: `SdkMessage::Unknown` — a `type` the SDK has never
    /// seen). Rather than let it degrade to [`RuntimeEventKind::Other`] and
    /// vanish, the stream reader surfaces it to the conversation so no agent
    /// output disappears without trace. Carries the raw JSON for display and
    /// diagnosis.
    Unknown {
        raw: Value,
    },
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeTurnStartedSource {
    /// Provider-confirmed activity, including autonomous resumed turns.
    ProviderActivity,
    ContextCompaction,
    ManualCompact,
}

impl RuntimeTurnStartedSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ProviderActivity => "provider_activity",
            Self::ContextCompaction => "context_compaction",
            Self::ManualCompact => "manual_compact",
        }
    }
}

/// Lifecycle of the agent's underlying transport, surfaced provider-neutral
/// so any adapter can opt in.
#[derive(Debug, Clone)]
pub enum RuntimeStreamStatus {
    /// The transport is degraded (reconnecting, no heartbeat, reconcile
    /// failed). Carries a free-form reason, shown as is.
    Degraded { reason: String },
    /// The transport recovered after a degraded period.
    Recovered,
}

/// Provider-neutral metadata captured from a compaction boundary event.
///
/// Cadencr persists this alongside the `compact_divider` block so the UI can
/// surface why the compaction happened and how many tokens were freed.
#[derive(Debug, Clone, Default, Serialize)]
pub struct RuntimeCompactMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_tokens: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct RuntimeInitEvent {
    pub model: Option<String>,
    pub mcp_servers: Vec<super::config::RuntimeMcpServerStatus>,
    pub context_window: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct RuntimeAssistantMessage {
    pub model: Option<String>,
    pub content: Vec<RuntimeContentBlock>,
}

/// Borrowed view of a [`RuntimeEventKind::ProviderError`], returned by
/// [`RuntimeEvent::provider_error`](super::RuntimeEvent::provider_error).
#[derive(Debug, Clone, Copy)]
pub struct RuntimeProviderError<'a> {
    pub message: &'a str,
    pub code: Option<&'a str>,
    pub parent_tool_use_id: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct RuntimeUserMessage {
    pub content: Vec<RuntimeUserContentBlock>,
}

#[derive(Debug, Clone)]
pub enum RuntimeContentBlock {
    Text {
        text: String,
    },
    Thinking {
        thinking: String,
    },
    ToolUse {
        id: String,
        name: String,
        input: Value,
    },
    Other,
}

#[derive(Debug, Clone)]
pub enum RuntimeUserContentBlock {
    ToolResult {
        tool_use_id: Option<String>,
        is_error: bool,
        content: Value,
    },
    Other,
}

#[derive(Debug, Clone)]
pub enum RuntimeStreamEvent {
    MessageStart {
        model: Option<String>,
        input_tokens: Option<u64>,
    },
    ContentBlockStart {
        index: u64,
        block: RuntimeContentBlock,
    },
    ContentBlockDelta {
        index: u64,
        delta: RuntimeContentDelta,
    },
    ContentBlockStop {
        index: u64,
    },
    Other,
}

#[derive(Debug, Clone)]
pub enum RuntimeContentDelta {
    Text { text: String },
    Thinking { thinking: String },
    InputJson { partial_json: String },
}
