mod adapter_defaults;
mod adapter_trait;
mod branching;
mod capabilities;
pub mod catalog;

/// Time allowed to close runtimes and again to drain their streams.
pub const RUNTIME_SHUTDOWN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);
mod config;
mod conversation_history;
mod error;
mod event;
mod event_background;
mod event_mode;
mod event_prompt;
mod event_suggestion;
mod event_types;
mod goal;
mod permission;
mod permission_preview;
pub use permission_preview::extract_permission_preview;
mod profiles;
mod prompt_attachments;
mod quota;
mod session;
mod session_config;
mod stall_watch;
mod subagent;
mod tool_barrier;
mod user_shell;

pub use adapter_trait::AgentRuntimeAdapter;
pub use branching::{BranchContext, BranchError, BranchResult, HistoryContext, SessionBranching};
pub use capabilities::{
    AccessModes, CatalogSnapshot, PermissionModes, PromptReceipts, ReadOnlyGuarantee,
    RuntimeCapabilities,
};
pub use config::{
    access_mode_wire, cadencr_mcp_required_tools, parse_access_mode_wire, static_config_paths,
    LegacyAccessMode, ResolvedRuntimeProfile, RuntimeAccessMode, RuntimeAccessModeChange,
    RuntimeConfigOverrides, RuntimeEffectiveConfig, RuntimeMcpServerConfig, RuntimeMcpServerStatus,
    RuntimePermissionMode, RuntimePurpose, RuntimeSpawnConfig, RuntimeTokenUsage,
    RuntimeTokenUsageEntry, RuntimeUsage,
};
pub use conversation_history::{ConversationHistorySource, SavedConversation, SavedTranscript};
pub use error::{cli_not_found_message, RuntimeError, RuntimeProfileError};
pub use event::RuntimeStreamScope;
pub use event_types::{
    BackgroundAgentSignal, RuntimeAssistantMessage, RuntimeCompactMetadata, RuntimeContentBlock,
    RuntimeContentDelta, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, RuntimeInitEvent,
    RuntimeResultError, RuntimeStreamEvent, RuntimeStreamStatus, RuntimeTurnStartedSource,
    RuntimeUserContentBlock, RuntimeUserMessage, ScheduledWakeup,
};
pub use goal::{GoalAction, GoalControl, GoalSource, GoalStatus, RuntimeGoal};
pub use permission::{
    RuntimeCompactionStrategy, RuntimePermissionDecision, RuntimePermissionOption,
    RuntimePermissionRequest, RuntimePermissionResponse, RuntimePermissionResponseKind,
    RuntimePermissionResponseRoute, RuntimePermissionUpdate, RuntimePromptCommandPlacement,
    RuntimePromptCommandPolicy, RuntimeSkillReferenceTrigger, RuntimeSlashCommand,
    RuntimeSlashCommandKind, RuntimeToolPermissionHandler, RuntimeToolPermissionRequest,
    RuntimeToolPermissionResult,
};
pub use profiles::LocalProfileSource;
pub use quota::{
    QuotaCredits, QuotaReading, QuotaSnapshot, QuotaSource, QuotaUnavailable, QuotaWindow,
};
#[cfg(any(test, feature = "test-support"))]
pub use session::test_support::DummySession;
pub use session::{
    AgentRuntimeSession, RuntimeMessageRx, RuntimeSessionHandle, RuntimeSessionWeakHandle,
    WithdrawnInputs, STOP_ESCALATION_GRACE,
};
pub use session_config::{
    RuntimeSessionConfigChoices, RuntimeSessionConfigKind, RuntimeSessionConfigOption,
    RuntimeSessionConfigSelectGroup, RuntimeSessionConfigSelectOption,
    RuntimeSessionConfigSnapshot, RuntimeSessionConfigValue,
};
pub use stall_watch::{stall_check_interval, StallWatch, PROCESS_EXIT_GRACE, STALL_THRESHOLD};
pub use subagent::{
    is_subagent_tool_name, non_empty_str, stop_reason, subagent_result_text,
    summarize_subagent_result, KnownSubagent, RuntimeSubagentPatch, RuntimeSubagentStatus,
    RuntimeSubagentUpdate, SUBAGENT_TOOL_NAMES,
};
pub use tool_barrier::{RuntimeToolBarrier, RuntimeToolHold};
pub use user_shell::RuntimeUserShellStrategy;

pub use prompt_attachments::RuntimePromptAttachment;
pub use prompt_attachments::{
    decode_text as decode_prompt_attachment_text, default_prompt_attachment_block,
};
