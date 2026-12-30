import type { AgentMessageOrigin } from "@/api/generated";
import type { PromptDeliveryState } from "@/types/agent";

/** Renderer metadata that follows local block copies and is omitted from serialization. */
export const blockPreviewOmission = Symbol("blockPreviewOmission");
/** The Bash preview may have clipped its command or metadata as well as its output. */
export const bashPreviewMayOmitMetadata = Symbol("bashPreviewMayOmitMetadata");

type BlockType =
  | "text"
  | "code"
  | "tool_call"
  | "tool_result"
  | "thinking"
  | "user_message"
  | "turn_summary"
  | "model_switch"
  | "tool_summary"
  | "compact_divider"
  | "clear_divider"
  | "turn_interrupted"
  | "error";

export interface AgentBlockData {
  id: string;
  type: BlockType;
  content: string;
  /** For tool_call blocks */
  toolName?: string;
  /** For tool_call blocks — JSON string of arguments */
  toolArgs?: string;
  /** For tool_result blocks */
  isError?: boolean;
  /** For code blocks */
  language?: string;
  /** The tool_use_id from the SDK (for tool_call blocks) */
  toolUseId?: string;
  /** Parent tool_use_id if this block comes from a subagent */
  parentToolUseId?: string | null;
  /**
   * On a tool call and its result: the sub-agent registry has a run for the
   * call. It says so for a call no tool name gives away (a skill that ran in a
   * sub-agent); see `isSubagentCarrier`.
   */
  subagent?: true;
  /** Child blocks nested under this Task block, or a tool_summary's turn detail */
  childBlocks?: AgentBlockData[];
  /** Whether this Task's subagent has completed */
  taskComplete?: boolean;
  /**
   * Whether this Task's subagent runs in the background. Claude's harness may
   * launch a subagent asynchronously: the Agent tool returns an immediate
   * "Async agent launched" ack (not the real output), and the subagent's work
   * streams afterward, interleaved with the main agent. Such a subagent must
   * NOT be completed by its own tool_result (the ack) nor by a context switch
   * away from it — only `turn_complete` truly ends it.
   */
  taskBackground?: boolean;
  /** Persisted DB message id used for chronological ordering and branching. */
  messageDbId?: number;
  /** Stable Cadencr-owned logical identity for a persisted user message. */
  messageUuid?: string;
  /** The tool name that produced this tool_result (resolved from parent tool_call) */
  sourceToolName?: string;
  /** ISO timestamp from the DB message */
  createdAt?: string;
  /** Model name for assistant messages (e.g. "claude-opus-4-6") */
  model?: string;
  /** Plan approval status — set after user approves or rejects */
  planApprovalStatus?: "approved" | "rejected";
  /** Whether `content` was server-side truncated and needs full-content fetch on expand. */
  truncatedContent?: boolean;
  /** UTF-8 size of the complete content behind a truncated server preview. */
  fullContentBytes?: number;
  /** Client-only location of a marker we inserted or identified at hydration. */
  [blockPreviewOmission]?: { content: string; start: number; end: number };
  [bashPreviewMayOmitMetadata]?: true;
  /** Receipt state for local user prompt blocks when a runtime supports it. */
  promptDeliveryState?: PromptDeliveryState;
  /** The last message id written when the agent took this prompt in. */
  receivedThrough?: number;
  /** For `error` blocks — machine-readable code from the backend. */
  errorCode?: string;
  /** Provenance for machine-generated prompts and tool results. */
  origin?: AgentMessageOrigin | null;
  /** Keep compact-flow rows stable across a paginated history seam. */
  compactFlowBreakBefore?: true;
}
