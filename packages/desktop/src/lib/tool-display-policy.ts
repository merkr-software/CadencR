import type { AgentBlockData } from "@/types/agent-block";
import type { UiTranslator } from "@/lib/i18n/ui";
import { parseToolArgsObject, stringArg } from "@/lib/tool-args";

export interface SkillPresentation {
  name: string;
  args: string;
}

export function displayToolName(
  normalizedName: string | undefined,
  isSkill: boolean,
  t: UiTranslator,
): string {
  if (isSkill) return t("conversation.stream.compactToolLine.skill", "Skill");
  return normalizedName ?? t("conversation.stream.toolCallBlock.unknown", "unknown");
}

/**
 * Tools a sub-agent calls to hand its final report back to its parent. The
 * report is shown as the sub-agent's result, not as one of its actions.
 */
export const SUBAGENT_HANDBACK_TOOL_NAMES: ReadonlySet<string> = new Set(["SubagentHandback"]);

/** A dispatch tool that launches a sub-agent; adapters map every provider onto these. */
function isSubagentToolName(name: string | undefined): boolean {
  return name === "Task" || name === "Agent";
}

/**
 * A tool call that launched a sub-agent (its carrier), whichever provider: by
 * its dispatch tool, known as soon as it is called, or because the backend's
 * registry says so.
 */
export function isSubagentCarrier(
  block: Pick<AgentBlockData, "type" | "toolName" | "subagent">,
): boolean {
  return block.type === "tool_call" && (!!block.subagent || isSubagentToolName(block.toolName));
}

/** What a sub-agent's carrier returned: its report, or why it has none. */
export function isSubagentResult(
  block: Pick<AgentBlockData, "type" | "sourceToolName" | "subagent">,
): boolean {
  return (
    block.type === "tool_result" && (!!block.subagent || isSubagentToolName(block.sourceToolName))
  );
}

const INTERNAL_TOOL_NAMES = new Set([
  ...SUBAGENT_HANDBACK_TOOL_NAMES,
  "closeAgent",
  "close_agent",
  "create_goal",
  "followupTask",
  "get_goal",
  "interruptAgent",
  "listAgents",
  "request_user_input",
  "resumeAgent",
  "sendInput",
  "sendMessage",
  "send_input",
  "resume_agent",
  "update_goal",
  "update_plan",
  "wait",
  "wait_agent",
  "write_stdin",
]);

export function shouldHideToolCall(toolName: string | undefined): boolean {
  if (!toolName) return false;
  return (
    INTERNAL_TOOL_NAMES.has(toolName) ||
    toolName.startsWith("collaboration__") ||
    toolName.startsWith("multi_agent_v1__")
  );
}

/**
 * Recognize the self-describing command-action shape used when a runtime reads
 * a skill entrypoint. Other providers' ordinary Read calls do not carry these
 * markers, so they remain untouched until they opt into the same semantics.
 */
export function semanticSkillPresentation(
  toolName: string | undefined,
  toolArgs: string | undefined,
): SkillPresentation | undefined {
  if (toolName !== "Read") return undefined;
  const args = parseToolArgsObject(toolArgs);
  if (!args || args.type !== "read" || typeof args.command !== "string") return undefined;
  const path = stringArg(args, "path", "file_path", "filePath");
  if (!path || !path.endsWith("/SKILL.md") || !path.includes("/skills/")) return undefined;
  const segments = path.split("/");
  const name = segments.at(-2);
  if (!name) return undefined;
  return { name, args: JSON.stringify({ skill: name }) };
}
