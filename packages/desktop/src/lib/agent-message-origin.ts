import type { AgentMessageOrigin } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";
import type { AgentBlockData } from "@/types/agent-block";
import { parseGeneratedSessionGate } from "@/lib/session-gate";
import { parseGeneratedSessionReply } from "@/lib/session-reply";

/** A user message another conversation's agent sent, rather than the person. */
export function isAgentSentMessage(
  block: AgentBlockData,
): block is AgentBlockData & { origin: AgentMessageOrigin } {
  return block.type === "user_message" && block.origin?.originKind === "session_generated";
}

/**
 * Whether the message folds when it is long. One the service cut short does
 * not: it already sits behind a "Show all" of its own.
 */
export function foldsAsReply(block: AgentBlockData): boolean {
  return isAgentSentMessage(block) && block.truncatedContent !== true;
}

/** `turn_interrupted` content the service writes when a restart cut the turn off. */
export const RESTART_INTERRUPTION = "restart";

/**
 * `turn_interrupted` content the service writes when a restart stopped the
 * background work (commands, agents, monitors, a scheduled wake-up) an agent
 * had left running after its turn ended.
 */
export const RESTART_BACKGROUND_INTERRUPTION = "restart_background";
export const QUIT_BACKGROUND_INTERRUPTION = "quit_background";

/** `turn_interrupted` content for a turn the user stopped by quitting Cadencr. */
export const QUIT_INTERRUPTION = "quit";

/** `turn_interrupted` content for a manual compaction a Stop cancelled. */
export const COMPACTION_STOPPED_INTERRUPTION = "compact";

/** The transcript marker of a turn a Cadencr restart cut off. */
export function isRestartInterruptionMarker(block: AgentBlockData): boolean {
  return block.type === "turn_interrupted" && block.content === RESTART_INTERRUPTION;
}

/** A marker the service wrote after it stopped: a restart or a quit. */
export function isServiceStopMarker(block: AgentBlockData): boolean {
  return (
    isRestartInterruptionMarker(block) ||
    (block.type === "turn_interrupted" &&
      (block.content === QUIT_INTERRUPTION ||
        block.content === RESTART_BACKGROUND_INTERRUPTION ||
        block.content === QUIT_BACKGROUND_INTERRUPTION))
  );
}

/** `agent_message_origins.note` of the prompt Cadencr sends after a restart. */
const RESTART_CONTINUATION_NOTE = "restart_continuation";

/**
 * Why Cadencr itself resumed a conversation: a restart cut its turn off, its
 * agent process died mid-turn, or the provider stayed unreachable.
 */
export type ContinuationCause = "restart" | "agentExit" | "providerRetry";

/** `agent_message_origins.note` → why Cadencr sent that "continue" prompt. */
const CONTINUATION_CAUSES = new Map<string, ContinuationCause>([
  [RESTART_CONTINUATION_NOTE, "restart"],
  ["agent_exit_continuation", "agentExit"],
  ["provider_retry_continuation", "providerRetry"],
]);

/** A user message Cadencr itself wrote, marked with `note`. */
function isSystemGeneratedMessage(block: AgentBlockData, note: string): boolean {
  return (
    block.type === "user_message" &&
    block.origin?.originKind === "system_generated" &&
    block.origin.note === note
  );
}

/**
 * Cadencr's own "continue" prompt, sent when a restart (an app update, a
 * rebuild, a crash) cut the conversation's turn off — not the person's words.
 */
export function isRestartContinuationMessage(block: AgentBlockData): boolean {
  return isSystemGeneratedMessage(block, RESTART_CONTINUATION_NOTE);
}

/** Why Cadencr sent this "continue" prompt; null for any other message. */
export function continuationCause(block: AgentBlockData): ContinuationCause | null {
  if (block.type !== "user_message" || block.origin?.originKind !== "system_generated") return null;
  return CONTINUATION_CAUSES.get(block.origin.note ?? "") ?? null;
}

/** `agent_message_origins.note` of what CadencR sends an agent looking after a pull request. */
const PR_AUTOPILOT_NOTE = "pr_autopilot";

/** The agent sent back to repair its pull request's checks, by the follow-up the user turned on. */
export function isPrAutopilotMessage(block: AgentBlockData): boolean {
  return isSystemGeneratedMessage(block, PR_AUTOPILOT_NOTE);
}

/** `agent_message_origins.note` of a `cadencr-ui` widget's answer (`prompt.send` `source`). */
const UI_SUBMISSION_NOTE = "ui_submission";

/**
 * The state a `cadencr-ui` widget sent when the user pressed its submit
 * button: the agent reads it, the transcript shows the locked widget instead.
 */
export function isUiSubmissionMessage(block: AgentBlockData): boolean {
  return isSystemGeneratedMessage(block, UI_SUBMISSION_NOTE);
}

/** Translate the generated interruption while preserving the canonical transcript. */
export function interruptedToolResultText(
  block: AgentBlockData,
  t: UiTranslator,
): string | undefined {
  if (
    block.type !== "tool_result" ||
    !block.isError ||
    block.origin?.originKind !== "system_generated"
  ) {
    return undefined;
  }
  switch (block.origin.note) {
    case "tool_interrupted_by_restart":
      return t(
        "conversation.stream.toolInterruption.restart",
        "Interrupted: Cadencr restarted before this finished.",
      );
    case "tool_interrupted_by_quit":
      return t(
        "conversation.stream.toolInterruption.quit",
        "Stopped: Cadencr quit before this finished.",
      );
    case "tool_interrupted_by_user":
      return t("conversation.stream.toolInterruption.user", "Stopped by the user.");
    case "tool_interrupted_by_agent_exit":
      return t(
        "conversation.stream.toolInterruption.agentExit",
        "Interrupted: the agent process ended before this finished.",
      );
    default:
      return undefined;
  }
}

/**
 * A message that carries its own name and time instead of the stream's
 * "User · time" line: one another agent sent (a plain bubble with a sender
 * tab), the pull request follow-up's (the same), or Cadencr's own "continue"
 * prompt (a "Resumed after…" divider).
 * Agent replies and gates render as their own cards instead (see
 * renderGeneratedSessionMessage).
 */
export function hasSenderTab(block: AgentBlockData): boolean {
  if (continuationCause(block) || isPrAutopilotMessage(block)) return true;
  return (
    isAgentSentMessage(block) &&
    !parseGeneratedSessionReply(block.content, block.origin) &&
    !parseGeneratedSessionGate(block.content, block.origin)
  );
}
