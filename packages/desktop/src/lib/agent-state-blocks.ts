/** Turns the blocks of an agent-state response into the ones the transcript holds. */

import type { AgentBlock } from "@/api/generated";
import {
  bashPreviewMayOmitMetadata,
  blockPreviewOmission,
  type AgentBlockData,
} from "@/types/agent-block";
import {
  applyBlockContentBudget,
  clampJsonText,
  withWirePreviewOmission,
} from "@/lib/block-content-budget";
import { canonicalMcpToolNameFromArgs, isMcpPlaceholderToolName } from "@/lib/mcp-tool-parser";
import { isSubagentCarrier } from "@/lib/tool-display-policy";
import { messageDbIdFromBlockId } from "@/stores/ws-user-message-reconciliation";

function nullToUndefined<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined;
}

export function serverBlocksToAgentBlocks(serverBlocks: AgentBlock[]): AgentBlockData[] {
  return serverBlocks.map((sb) => {
    const subagent = sb.subagent === true ? ({ subagent: true } as const) : {};
    const isSubagent = isSubagentCarrier({
      type: sb.type as AgentBlockData["type"],
      toolName: nullToUndefined(sb.toolName),
      ...subagent,
    });
    const childBlocks = sb.childBlocks
      ? serverBlocksToAgentBlocks(sb.childBlocks as unknown as AgentBlock[])
      : undefined;
    // Clamp before the block is retained: this is the only choke point every
    // hydrated and paginated block passes through. See `block-content-budget`.
    return applyBlockContentBudget(
      withWirePreviewOmission({
        id: sb.id,
        messageUuid: nullToUndefined(sb.messageUuid),
        promptDeliveryState: nullToUndefined(sb.promptDeliveryState),
        receivedThrough: nullToUndefined(sb.receivedThrough),
        messageDbId: messageDbIdFromBlockId(sb.id) ?? undefined,
        type: sb.type as AgentBlockData["type"],
        content: sb.content,
        toolName: nullToUndefined(sb.toolName),
        toolArgs: nullToUndefined(sb.toolArgs),
        isError: nullToUndefined(sb.isError),
        toolUseId: nullToUndefined(sb.toolUseId),
        parentToolUseId: sb.parentToolUseId ?? null,
        childBlocks,
        ...subagent,
        sourceToolName: nullToUndefined(sb.sourceToolName),
        createdAt: nullToUndefined(sb.createdAt),
        model: nullToUndefined(sb.model),
        origin: sb.origin ?? null,
        truncatedContent: sb.truncatedContent === true,
        fullContentBytes: nullToUndefined(sb.fullContentBytes),
        // The wire can clip Bash metadata after output was already tail-capped.
        // In that case it cannot report the original size.
        [bashPreviewMayOmitMetadata]:
          sb.toolName === "Bash" && sb.truncatedContent === true ? true : undefined,
        // DB-loaded sub-agents are always complete (streaming state handles the active one)
        ...(isSubagent ? { taskComplete: true } : {}),
      }),
    );
  });
}

const NO_TRUNCATED_TOOL_UPDATES: ReadonlySet<string> = new Set();

/** Apply persisted in-place tool-call revisions without mutating held state. */
export function applyToolCallUpdates(
  blocks: AgentBlockData[],
  updates: Record<string, string | null> | null | undefined,
  truncatedIds: ReadonlySet<string> = NO_TRUNCATED_TOOL_UPDATES,
): AgentBlockData[] {
  if (!updates || Object.keys(updates).length === 0) return blocks;
  let changed = false;
  const mapped = blocks.map<AgentBlockData>((block) => {
    const next = applyToolCallUpdateToBlock(block, updates, truncatedIds);
    if (next !== block) changed = true;
    return next;
  });
  return changed ? mapped : blocks;
}

function applyToolCallUpdateToBlock(
  block: AgentBlockData,
  updates: Record<string, string | null>,
  truncatedIds: ReadonlySet<string>,
): AgentBlockData {
  const children = block.childBlocks
    ? applyToolCallUpdates(block.childBlocks, updates, truncatedIds)
    : block.childBlocks;
  const candidate = toolCallUpdateCandidate(block, updates);
  const promotedToolName =
    candidate && isMcpPlaceholderToolName(block.toolName)
      ? canonicalMcpToolNameFromArgs(candidate.raw)
      : undefined;
  const clamped = candidate ? clampJsonText(candidate.raw) : undefined;
  const truncated =
    clamped?.truncated || (candidate && truncatedIds.has(candidate.id)) ? true : undefined;
  const contentChanged =
    clamped != null &&
    (block.content !== clamped.text ||
      block.toolArgs !== clamped.text ||
      block.truncatedContent !== truncated);
  if (!contentChanged && !promotedToolName && children === block.childBlocks) return block;
  return {
    ...block,
    ...(promotedToolName ? { toolName: promotedToolName } : {}),
    ...(contentChanged ? revisedToolContentPatch(block.toolName, clamped.text, truncated) : {}),
    ...(children === block.childBlocks ? {} : { childBlocks: children }),
  };
}

function toolCallUpdateCandidate(
  block: AgentBlockData,
  updates: Record<string, string | null>,
): { id: string; raw: string } | undefined {
  if (block.type !== "tool_call") return undefined;
  const persistedId = block.messageDbId == null ? undefined : `msg-${block.messageDbId}`;
  const id = block.id in updates ? block.id : persistedId;
  const raw = id ? updates[id] : undefined;
  return typeof raw === "string" && id ? { id, raw } : undefined;
}

function revisedToolContentPatch(
  toolName: string | undefined,
  text: string,
  truncated: true | undefined,
): Partial<AgentBlockData> {
  // The revision's own size is unknown; a stale one would mislabel it.
  return {
    content: text,
    toolArgs: text,
    truncatedContent: truncated,
    fullContentBytes: undefined,
    [blockPreviewOmission]: undefined,
    [bashPreviewMayOmitMetadata]: toolName === "Bash" && truncated ? true : undefined,
  };
}
