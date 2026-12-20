mod adapter_defaults;
mod adapter_trait;
mod branching;
mod capabilities;
pub mod catalog;
mod config;
mod error;
mod event;
mod event_background;
mod event_mode;
mod event_prompt;
mod event_types;
mod permission;
mod profiles;
mod prompt_attachments;
mod session;
mod session_config;
mod stall_watch;
mod subagent;
mod tool_barrier;
mod tool_input;
mod user_shell;

pub use adapter_trait::AgentRuntimeAdapter;
pub use branching::{BranchContext, BranchError, BranchResult, HistoryContext, SessionBranching};
pub use capabilities::{
    AccessModes, CatalogSnapshot, PermissionModes, PromptReceipts, RuntimeCapabilities,
};
pub use config::{
    access_mode_wire, parse_access_mode_wire, static_config_paths, LegacyAccessMode,
    ResolvedRuntimeProfile, RuntimeAccessMode, RuntimeAccessModeChange, RuntimeConfigOverrides,
    RuntimeEffectiveConfig, RuntimeMcpServerConfig, RuntimeMcpServerStatus, RuntimePermissionMode,
    RuntimePurpose, RuntimeSpawnConfig, RuntimeTokenUsage, RuntimeTokenUsageEntry, RuntimeUsage,
};
pub use error::{RuntimeError, RuntimeProfileError};
pub use event::RuntimeStreamScope;
pub use event_types::{
    BackgroundAgentSignal, RuntimeAssistantMessage, RuntimeCompactMetadata, RuntimeContentBlock,
    RuntimeContentDelta, RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata, RuntimeInitEvent,
    RuntimeResultError, RuntimeStreamEvent, RuntimeStreamStatus, RuntimeTurnStartedSource,
    RuntimeUserContentBlock, RuntimeUserMessage, ScheduledWakeup,
};
pub use permission::{
    RuntimeCompactionStrategy, RuntimePermissionDecision, RuntimePermissionOption,
    RuntimePermissionRequest, RuntimePermissionResponse, RuntimePermissionResponseKind,
    RuntimePermissionResponseRoute, RuntimePermissionUpdate, RuntimePromptCommandPlacement,
    RuntimePromptCommandPolicy, RuntimeSkillReferenceTrigger, RuntimeSlashCommand,
    RuntimeSlashCommandKind, RuntimeToolPermissionRequest, RuntimeToolPermissionResult,
};
pub use profiles::LocalProfileSource;
#[cfg(test)]
pub(crate) use session::test_support::DummySession;
pub use session::{
    AgentRuntimeSession, RuntimeMessageRx, RuntimeSessionHandle, RuntimeSessionWeakHandle,
    RuntimeToolPermissionHandler, WithdrawnInputs, STOP_ESCALATION_GRACE,
};
pub use session_config::{
    RuntimeSessionConfigChoices, RuntimeSessionConfigKind, RuntimeSessionConfigOption,
    RuntimeSessionConfigSelectGroup, RuntimeSessionConfigSelectOption,
    RuntimeSessionConfigSnapshot, RuntimeSessionConfigValue,
};
pub(crate) use stall_watch::{
    stall_check_interval, StallWatch, PROCESS_EXIT_GRACE, STALL_THRESHOLD,
};
pub use subagent::{
    is_subagent_tool_name, non_empty_str, stop_reason, subagent_result_text,
    summarize_subagent_result, KnownSubagent, RuntimeSubagentPatch, RuntimeSubagentStatus,
    RuntimeSubagentUpdate, SUBAGENT_TOOL_NAMES,
};
pub use tool_barrier::{RuntimeToolBarrier, RuntimeToolHold};
pub(crate) use tool_input::{is_file_change_tool_name, RuntimeToolInputBuffer};
pub use user_shell::RuntimeUserShellStrategy;

pub use prompt_attachments::RuntimePromptAttachment;
pub(crate) use prompt_attachments::{
    decode_text as decode_prompt_attachment_text, default_prompt_attachment_block,
};
