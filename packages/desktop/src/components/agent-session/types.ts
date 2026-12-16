import type { Loader2Icon } from "lucide-react";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayRowMode, HistoryGap } from "@/types/agent-stream";
import type { HistoryGapFillDirection } from "@/stores/ws-history-gaps";
import type { FillHistoryGapOptions } from "@/stores/ws-session-history-fill";
import type { AgentType } from "../../types/agent-types";
import type { PromptAttachmentPayload } from "../../types/agent-types";
import type { AgentQuestion, AgentQuestionAnswers } from "@/types/agent-question";
import type { TodoItem } from "@/types/agent";
import type { ContextUsageState } from "@/types/agent";
import type { PendingPermission } from "@/types/agent-permission";
// `AgentSession` is a live UI consumer — it reads the canonical 3-value
// status pushed by the backend. Workflow-level lifecycle decisions live
// elsewhere (and use the legacy `AgentStatus`).
import type { LiveAgentStatus as AgentStatus } from "@/types/agent";
import type { SlashCommand } from "@/lib/slash-command";
import type { PromptCommandPolicy } from "@/lib/prompt-command-policy";
import type { ThinkingEffortLevel } from "@/shared/thinking-effort";
import type { PermissionMode } from "@/types/permission-mode";
import type { AccessMode } from "@/types/access-mode";
import type { WorktreeMode } from "@/lib/worktree-mode";
import type {
  RuntimeProviderAccessModeOption,
  RuntimeProviderModeOption,
} from "@/api/agentRuntime";
import type { AgentCatalog } from "@/api/agentRuntime";
import type { ClaudeProfileSelection } from "./useClaudeProfileSelection";
import type { TurnLifecycle } from "@/stores/ws-turn-lifecycle";
import type { TurnClock } from "@/lib/turn-clock";
import type { RuntimeSelection } from "@/shared/models";
import type { RuntimeSessionConfigSnapshot, RuntimeSessionConfigValue } from "@/api/generated";

import type { SessionConfigError } from "@/stores/ws-session-types";
import type { PromptDispatchOptions } from "@/lib/ws-envelope";

export interface SessionConfigControls {
  config: RuntimeSessionConfigSnapshot | null;
  loading: boolean;
  supported: boolean | null;
  error: SessionConfigError | null;
  pendingId: string | null;
  onRefresh: () => void;
  onChange: (configId: string, value: RuntimeSessionConfigValue) => void;
}

export interface AgentSessionProps {
  /** The type of agent being displayed */
  agentType: AgentType;
  /** The blocks (stream output) to render */
  blocks: AgentBlockData[];
  /**
   * Pre-filtered subset of `blocks` excluding subagent children. When the
   * caller already maintains this incrementally (e.g. the WS session store),
   * forward it so AgentStream skips the per-render filter scan. Optional —
   * AgentStream falls back to filtering `blocks` itself when omitted.
   */
  rootBlocks?: AgentBlockData[];
  /**
   * Map from a tool_call's `toolUseId` to its `tool_result` block. Same
   * incremental-vs-fallback contract as `rootBlocks`.
   */
  toolResultMap?: Map<string, AgentBlockData>;
  /** Rendered Virtuoso row count prepended by older-history pagination. */
  historyPrependDisplayOffset?: number;
  /** Current status of the agent */
  status: AgentStatus;
  /** True while backend-confirmed context compaction is running. */
  isCompacting?: boolean;
  /** Provider-neutral lifecycle for active/paused/terminal turn state. */
  lifecycle?: TurnLifecycle;
  /** The running turn's clock, from the backend status book. */
  turnClock?: TurnClock | null;
  /**
   * Called when the user sends a message via the prompt bar. May return a
   * Promise — the prompt bar awaits it before clearing the input so a
   * failed pre-send step (e.g. saving worktree settings) doesn't drop the
   * user's text. Consumers should toast errors themselves.
   */
  onSend: (
    message: string,
    attachments?: PromptAttachmentPayload[],
    claudeProfile?: string,
    /** `source` marks a prompt the person did not type (a widget's answer). */
    options?: Pick<PromptDispatchOptions, "source" | "messageUuid">,
  ) => void | Promise<void>;
  /** Called when the user clicks the stop button */
  onStop: () => void;
  /** Active questions from AskUserQuestion tool calls */
  pendingQuestions?: AgentQuestion[];
  pendingQuestionRequestId?: string;
  /** Called when the user submits a response to questions */
  onAnswerSubmit?: (response: AgentQuestionAnswers) => void;
  /** When true, disables keyboard shortcuts in the question drawer */
  disableShortcuts?: boolean;
  /** Override label (e.g. for a named sub-agent) */
  label?: string;
  /** Override icon (lucide component) */
  icon?: typeof Loader2Icon;
  /** When true, wrap content in a collapsible panel. When false, render full-screen. */
  collapsible?: boolean;
  /** Additional class names */
  className?: string;
  /** Whether to show a "resumable" indicator */
  resumable?: boolean;
  /** Called when user clicks resume */
  onResume?: () => void;
  /** Whether the prompt bar send button should be disabled */
  disabled?: boolean;
  /** Controlled open state (collapsible mode only) */
  open?: boolean;
  /** Toggle callback (collapsible mode only) */
  onToggle?: () => void;
  /** Index for DOM-based keyboard navigation (sets data-nav-agent-index) */
  navAgentIndex?: number;
  /** Whether this agent can be deleted */
  canDelete?: boolean;
  /** Called when user clicks delete */
  onDelete?: () => void;
  /** Todo list from TodoWrite tool calls */
  todos?: TodoItem[] | null;
  /** Current permission mode (session agents only) */
  permissionMode?: PermissionMode;
  /** Called when user toggles permission mode */
  onPermissionModeToggle?: () => void;
  /** Sets a specific permission mode (the composer's mode menu). */
  onPermissionModeSet?: (mode: PermissionMode) => void;
  /** Whether the session's model can hold an `auto`-risk mode; undefined if unknown. */
  modelSupportsAutoMode?: boolean;
  /** Mid-turn prompts steer the running turn (else Enter queues them). */
  steeringAcknowledged?: boolean;
  /**
   * Per-provider opt-in modes the user has unlocked via provider settings.
   * Driven by provider-level opt-in workspace settings.
   */
  enabledOptInModes?: PermissionMode[];
  providerModes?: readonly RuntimeProviderModeOption[];
  providerAccessModes?: readonly RuntimeProviderAccessModeOption[];
  accessMode?: AccessMode;
  accessModeDefault?: AccessMode;
  isAccessModePending?: boolean;
  onAccessModeChange?: (mode: AccessMode) => void;
  /** Optional catalog query supplied by parents that already fetched it. */
  agentCatalog?: { data?: AgentCatalog };
  /** Pending plan approval from ExitPlanMode tool call */
  pendingPlanApproval?: {
    allowedPrompts?: Array<{ tool: string; prompt: string }>;
  } | null;
  /** Label for the approve button */
  planApproveLabel?: string;
  /** Error from a failed plan approval attempt */
  planApprovalError?: string | null;
  /** Called when user approves the plan */
  onPlanApprove?: () => void;
  /** Called when user requests changes to the plan */
  onPlanRequestChanges?: (feedback: string) => void;
  /** Called when user rejects the plan and stops the agent */
  onPlanReject?: () => void;
  /** Called when the active permission/question/plan gate is closed without approval */
  onGateClose?: () => void;
  /** Context usage data for this session */
  contextUsage?: ContextUsageState | null;
  /**
   * The confirmed runtime pair, or `null` while it is unknown. A single object
   * so the icon and the label cannot disagree — they now derive from the same
   * source rather than from two independently-updated props.
   */
  selection?: RuntimeSelection | null;
  /** Called when the user changes the provider before the first message */
  onProviderChange?: (providerId: string) => void;
  /**
   * Called when the user changes the model via the inline switcher. Receives
   * both the picked provider and model id so handlers don't have to read
   * (potentially stale) provider state from the WS store.
   */
  onModelChange?: (providerId: string, modelId: string) => void;
  /** Current thinking effort override for this live session (unvalidated from the store). */
  currentThinkingEffort?: string;
  /** Show a non-interactive model chip even when model changes are disabled. */
  showReadOnlyModel?: boolean;
  /** Called when the user changes live thinking effort */
  onThinkingEffortChange?: (thinkingEffort?: ThinkingEffortLevel) => void;
  /** Backend-confirmed Codex fast-mode state for this conversation. */
  fastMode?: boolean;
  /** Toggle Codex fast mode for subsequent turns. */
  onFastModeChange?: (enabled: boolean) => void | Promise<void>;
  /** Feature ID for file mention and slash command support in the prompt bar */
  featureId?: number;
  /** Project ID for slash command support and prompt history in the prompt bar */
  projectId?: number;
  /** Agent session DB ID for draft persistence */
  sessionId?: number;
  /** WS store key for WS-based history and draft persistence */
  wsSessionId?: string;
  /** Initial draft text (restored from DB) */
  /** Active subprocess ID for slash command support in the prompt bar */
  subprocessId?: string;
  /** Pending tool permission request from canUseTool callback */
  pendingPermission?: PendingPermission | null;
  /** Called when user makes a permission decision */
  onPermissionDecision?: (
    decision: "allow_once" | "allow_future" | "deny",
    feedback?: string,
    optionId?: string,
  ) => void;
  /**
   * True while a permission decision is in flight to the backend (between
   * click and ack). Disables option buttons and shows a loader so the user
   * does not double-submit.
   */
  isSubmittingPermission?: boolean;
  /** Called when user clicks "Mark Done" */
  onMarkDone?: () => void;
  /** Whether this agent is maximized (takes full height, hides others) */
  maximized?: boolean;
  /** Called when user clicks maximize/minimize */
  onToggleMaximize?: () => void;
  /** Optional externally-owned Claude profile selector state. */
  claudeProfileSelection?: ClaudeProfileSelection;
  /** Runtime provider ID backing this session */
  runtimeProvider?: string;
  /** Opaque runtime session ID to display above the prompt bar */
  runtimeSessionId?: string;
  sessionConfigControls?: SessionConfigControls;
  /** Override slash commands (bypasses tRPC fetch). Used by ws-session. */
  slashCommandsOverride?: SlashCommand[];
  /** Provider-owned syntax for invoking commands and skills. */
  promptCommandPolicy?: PromptCommandPolicy;
  /** Whether the override commands are still loading */
  slashCommandsLoading?: boolean;
  /** Why the provider's own commands could not be listed, shown in the `/` menu. */
  slashCommandsError?: string | null;
  /** Saved history not loaded yet; each gap is a transcript row (see `HistoryGap`). */
  historyGaps?: HistoryGap[];
  /**
   * Loads a gap's messages from the side the reader is on, as its row nears
   * the viewport. Rejects with the reason a page failed. Rows landing above
   * the reader keep their place through `historyPrependDisplayOffset`;
   * `displayMode` sizes them to what summary/compact actually render.
   */
  onFillHistoryGap?: (
    gapId: string,
    direction: HistoryGapFillDirection,
    options?: FillHistoryGapOptions,
  ) => Promise<void>;
  /**
   * Loads one prompt that sits in unloaded history, with the start of its
   * turn, so the message navigator can jump to it without paging through
   * everything in between. Resolves with whether the prompt is now loaded.
   */
  onLoadPromptTurn?: (messageDbId: number, displayMode?: DisplayRowMode) => Promise<boolean>;
  /**
   * Pre-first-prompt branch/worktree picker — a two-chip group: a Branch chip
   * (chevron + virtualized branch list, default = the project's current
   * branch) and an explicit behavior menu (`WorktreeMode`). The chip renders
   * only when the embedder supplies the project id, mode, and both setters.
   */
  worktreeProjectId?: number;
  worktreeDefaultBranch?: string;
  worktreeProjectPath?: string;
  worktreeMode?: WorktreeMode;
  /** A pending worktree needs a folder choice before the first Git commit. */
  needsFolderChoice?: boolean;
  onWorktreeModeChange?: (mode: WorktreeMode) => void;
  worktreeSelectedBranch?: string | null;
  onWorktreeBranchChange?: (next: string | null) => void;
  /**
   * Whether the agent tab is the visible tab for this feature. Forwarded
   * to `AgentPromptBar` so its agent-menu shortcuts (⌘P open model picker,
   * ⌘↵, ⇧Tab, ⌘⇧Z) only fire when the agent tab is active. Default: true.
   */
  agentTabActive?: boolean;
  /**
   * Paint the last messages in the commit that mounts the conversation, ahead
   * of the virtualized list (`TranscriptTailPreview`). Set for the full-page
   * workspace; off by default.
   */
  openingPreview?: boolean;
}

/** Handle exposed by AgentSession via forwardRef */
export interface AgentSessionHandle {
  /** Focus the prompt bar textarea */
  focusPromptBar: () => void;
  /**
   * Focus the most relevant interactive element in priority order:
   * 1. Permission prompt first button (if pending)
   * 2. Prompt bar / question drawer
   * 3. Header (fallback)
   */
  focusActiveInput: () => void;
  /** Whether the collapsible panel is currently open */
  isOpen: boolean;
}
