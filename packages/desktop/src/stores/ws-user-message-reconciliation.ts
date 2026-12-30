import type { AgentBlockData } from "@/types/agent-block";
import { applyBlockContentBudget } from "@/lib/block-content-budget";
import { isCanonicalMcpToolName, isMcpPlaceholderToolName } from "@/lib/mcp-tool-parser";
import { normalizeMessageUuid } from "@/lib/message-uuid";
import { isFileChangeTool } from "@/lib/tool-adapter";
import { adoptSubagentCarriers } from "@/lib/subagents/subagent-carriers";
import { parseToolArgsObject } from "@/lib/tool-args";
import { movePendingPromptBlocksToTail, placeReceivedPrompts } from "./ws-pending-prompts";

import { blockMessageDbId } from "./ws-message-identity";
import { recoverToolMessageIds } from "./ws-tool-message-identity";

export { blockMessageDbId, messageDbIdFromBlockId } from "./ws-message-identity";

export interface CanonicalUserMessage {
  messageId: number;
  messageUuid: string;
  text: string;
  createdAt: string;
  origin?: AgentBlockData["origin"];
  promptDeliveryState?: AgentBlockData["promptDeliveryState"];
}

export function canonicalUserMessageBlock(message: CanonicalUserMessage): AgentBlockData {
  // This is the *only* producer of live `user_message` blocks — `processSdkMessage`
  // never emits one — so the budget has to be applied here too. Without it a
  // just-sent screenshot prompt stays inline in the store for the rest of the
  // session and is only off-loaded on the next hydration. See `block-content-budget`.
  return applyBlockContentBudget({
    id: `msg-${message.messageId}`,
    type: "user_message",
    content: message.text,
    isError: false,
    messageDbId: message.messageId,
    messageUuid: message.messageUuid,
    createdAt: message.createdAt,
    ...(message.origin ? { origin: message.origin } : {}),
    ...(message.promptDeliveryState ? { promptDeliveryState: message.promptDeliveryState } : {}),
  });
}

/**
 * Upsert one canonical user message without changing its chronological slot.
 * UUID is primary; DB id is the legacy-row fallback.
 */
export function upsertCanonicalUserMessage(
  blocks: AgentBlockData[],
  message: CanonicalUserMessage,
  atSubmission = false,
): AgentBlockData[] {
  const incoming = canonicalUserMessageBlock(message);
  const existingIndex = blocks.findIndex((block) => sameMessageIdentity(block, incoming));
  if (existingIndex === -1) {
    return orderPendingPrompts(insertByDatabaseOrder(blocks, incoming), atSubmission);
  }

  const existing = blocks[existingIndex];
  const merged = mergeCanonicalUserBlock(existing, incoming);
  if (canonicalBlocksEqual(existing, merged)) return orderPendingPrompts(blocks, atSubmission);
  const next = [...blocks];
  next[existingIndex] = merged;
  return orderPendingPrompts(next, atSubmission);
}

/** Merge REST/reconnect/pagination blocks into live state without duplicate rows. */
export function mergeCanonicalBlocks(
  existing: AgentBlockData[],
  incoming: AgentBlockData[],
  atSubmission = false,
): AgentBlockData[] {
  if (incoming.length === 0) return existing;
  return placeReceivedPrompts(
    mergeRows(adoptSubagentCarriers(existing, incoming), incoming, atSubmission),
  );
}

function mergeRows(
  existing: AgentBlockData[],
  incoming: AgentBlockData[],
  atSubmission: boolean,
): AgentBlockData[] {
  existing = recoverToolMessageIds(existing, incoming);
  const indexes = buildIdentityIndexes(existing);
  let working = existing;
  for (const block of incoming) {
    const matchIndex = findIdentityIndex(indexes, working, block);
    if (matchIndex === -1) {
      if (working === existing) working = [...existing];
      const index = working.length;
      working.push(block);
      registerIdentity(indexes, block, index);
      continue;
    }
    if (block.type !== "user_message") {
      const original = working[matchIndex];
      const held = upgradePlaceholderMcpCall(enrichFileChangeCall(original, block), block);
      if (!block.childBlocks?.length && held === original) continue;
      const mergedChildren = block.childBlocks?.length
        ? mergeRows(held.childBlocks ?? [], block.childBlocks, atSubmission)
        : held.childBlocks;
      if (mergedChildren === held.childBlocks && held === original) continue;
      if (working === existing) working = [...existing];
      working[matchIndex] =
        mergedChildren === held.childBlocks ? held : { ...held, childBlocks: mergedChildren };
      continue;
    }
    const nextBlock = mergeCanonicalUserBlock(working[matchIndex], block);
    if (canonicalBlocksEqual(working[matchIndex], nextBlock)) continue;
    if (working === existing) working = [...existing];
    working[matchIndex] = nextBlock;
    registerIdentity(indexes, nextBlock, matchIndex);
  }
  // New rows are inserted in database order. Only providers that pin pending
  // prompts to the tail need a second placement pass after a page merge.
  const merged =
    working.length === existing.length
      ? working
      : mergeAdditionsByDatabaseOrder(
          working.slice(0, existing.length),
          working.slice(existing.length),
        );
  return atSubmission ? merged : movePendingPromptBlocksToTail(merged);
}

/** Give the prompts of saved history the place they have in the live transcript. */
export function orderPrompts(blocks: AgentBlockData[], atSubmission = false): AgentBlockData[] {
  return orderPendingPrompts(placeReceivedPrompts(blocks), atSubmission);
}

export function orderPendingPrompts(
  blocks: AgentBlockData[],
  atSubmission = false,
): AgentBlockData[] {
  if (!atSubmission) return movePendingPromptBlocksToTail(blocks);
  // A REST snapshot can arrive before session.initialized reveals the receipt
  // policy. Restore any pending rows already pinned past a later database row.
  let greatestId = 0;
  for (const block of blocks) {
    const id = blockMessageDbId(block);
    if (id === null) continue;
    if (id < greatestId && block.promptDeliveryState === "pending_agent") {
      const pending = blocks.filter((row) => row.promptDeliveryState === "pending_agent");
      const other = blocks.filter((row) => row.promptDeliveryState !== "pending_agent");
      return mergeAdditionsByDatabaseOrder(other, pending);
    }
    greatestId = Math.max(greatestId, id);
  }
  return blocks;
}

function upgradePlaceholderMcpCall(held: AgentBlockData, incoming: AgentBlockData): AgentBlockData {
  if (
    held.type !== "tool_call" ||
    incoming.type !== "tool_call" ||
    !isMcpPlaceholderToolName(held.toolName) ||
    !isCanonicalMcpToolName(incoming.toolName)
  ) {
    return held;
  }
  const hasIncomingContent = incoming.content.trim().length > 0 && incoming.content.trim() !== "{}";
  return applyBlockContentBudget({
    ...held,
    toolName: incoming.toolName,
    ...(hasIncomingContent
      ? {
          content: incoming.content,
          toolArgs: incoming.toolArgs ?? incoming.content,
          truncatedContent: incoming.truncatedContent,
          fullContentBytes: incoming.fullContentBytes,
        }
      : {}),
  });
}

function enrichFileChangeCall(held: AgentBlockData, incoming: AgentBlockData): AgentBlockData {
  if (held.type !== "tool_call" || !isFileChangeTool(held.toolName)) return held;
  const current = parseToolArgsObject(held.toolArgs ?? held.content);
  if (!current || "patch_text" in current) return held;
  if (incoming.truncatedContent) {
    return held.truncatedContent ? held : { ...held, truncatedContent: true };
  }
  const enriched = parseToolArgsObject(incoming.toolArgs ?? incoming.content);
  if (!enriched || !("patch_text" in enriched)) return held;
  const content = JSON.stringify({ ...current, patch_text: enriched.patch_text });
  return applyBlockContentBudget({ ...held, content, toolArgs: content });
}

export function sameMessageIdentity(left: AgentBlockData, right: AgentBlockData): boolean {
  if (left.messageUuid && right.messageUuid) {
    return normalizeMessageUuid(left.messageUuid) === normalizeMessageUuid(right.messageUuid);
  }
  const leftId = blockMessageDbId(left);
  const rightId = blockMessageDbId(right);
  if (leftId != null && rightId != null) return leftId === rightId;
  return left.id === right.id;
}

function insertByDatabaseOrder(
  blocks: AgentBlockData[],
  incoming: AgentBlockData,
): AgentBlockData[] {
  const messageId = blockMessageDbId(incoming);
  if (messageId == null) return [...blocks, incoming];
  const insertionIndex = blocks.findIndex((block) => {
    const heldId = blockMessageDbId(block);
    return heldId != null && heldId > messageId;
  });
  if (insertionIndex === -1) return [...blocks, incoming];
  return [...blocks.slice(0, insertionIndex), incoming, ...blocks.slice(insertionIndex)];
}

function mergeCanonicalUserBlock(
  existing: AgentBlockData,
  incoming: AgentBlockData,
): AgentBlockData {
  const promptDeliveryState = laterDeliveryState(
    existing.promptDeliveryState,
    incoming.promptDeliveryState,
  );
  return {
    ...existing,
    ...incoming,
    origin: incoming.origin ?? existing.origin,
    ...(promptDeliveryState ? { promptDeliveryState } : {}),
  };
}

interface IdentityIndexes {
  byUuid: Map<string, number>;
  byDatabaseId: Map<number, number>;
  byBlockId: Map<string, number>;
}

function buildIdentityIndexes(blocks: AgentBlockData[]): IdentityIndexes {
  const indexes: IdentityIndexes = {
    byUuid: new Map(),
    byDatabaseId: new Map(),
    byBlockId: new Map(),
  };
  blocks.forEach((block, index) => registerIdentity(indexes, block, index));
  return indexes;
}

function registerIdentity(indexes: IdentityIndexes, block: AgentBlockData, index: number): void {
  if (block.messageUuid) indexes.byUuid.set(normalizeMessageUuid(block.messageUuid), index);
  const databaseId = blockMessageDbId(block);
  if (databaseId != null) indexes.byDatabaseId.set(databaseId, index);
  indexes.byBlockId.set(block.id, index);
}

function findIdentityIndex(
  indexes: IdentityIndexes,
  blocks: AgentBlockData[],
  incoming: AgentBlockData,
): number {
  const candidates = new Set<number>();
  if (incoming.messageUuid) {
    const byUuid = indexes.byUuid.get(normalizeMessageUuid(incoming.messageUuid));
    if (byUuid != null) candidates.add(byUuid);
  }
  const databaseId = blockMessageDbId(incoming);
  if (databaseId != null) {
    const byDatabaseId = indexes.byDatabaseId.get(databaseId);
    if (byDatabaseId != null) candidates.add(byDatabaseId);
  }
  const byBlockId = indexes.byBlockId.get(incoming.id);
  if (byBlockId != null) candidates.add(byBlockId);
  for (const index of candidates) {
    if (sameMessageIdentity(blocks[index], incoming)) return index;
  }
  return -1;
}

function mergeAdditionsByDatabaseOrder(
  existing: AgentBlockData[],
  additions: AgentBlockData[],
): AgentBlockData[] {
  const ordered = additions
    .map((block, index) => ({ block, index, databaseId: blockMessageDbId(block) }))
    .sort((left, right) => {
      if (left.databaseId == null) return right.databaseId == null ? left.index - right.index : 1;
      if (right.databaseId == null) return -1;
      return left.databaseId - right.databaseId || left.index - right.index;
    });
  const result: AgentBlockData[] = [];
  // session.ended has no row id. Match live Stops only within the same
  // turn, even if missed text arrives on an earlier replay page.
  let liveStop = -1;
  function append(block: AgentBlockData, databaseId: number | null): void {
    if (block.type === "user_message" || block.type === "turn_summary") liveStop = -1;
    if (block.type === "turn_interrupted") {
      if (databaseId != null && liveStop >= 0 && result[liveStop].content === block.content) {
        result.splice(liveStop, 1);
      }
      liveStop = databaseId == null ? result.length : -1;
    }
    result.push(block);
  }
  let additionIndex = 0;
  for (const block of existing) {
    const databaseId = blockMessageDbId(block);
    while (additionIndex < ordered.length) {
      const addition = ordered[additionIndex];
      if (addition.databaseId == null || databaseId == null || addition.databaseId >= databaseId) {
        break;
      }
      append(addition.block, addition.databaseId);
      additionIndex += 1;
    }
    append(block, databaseId);
  }
  while (additionIndex < ordered.length) {
    const addition = ordered[additionIndex];
    append(addition.block, addition.databaseId);
    additionIndex += 1;
  }
  return result;
}

function laterDeliveryState(
  existing: AgentBlockData["promptDeliveryState"],
  incoming: AgentBlockData["promptDeliveryState"],
): AgentBlockData["promptDeliveryState"] {
  if (existing === "received_agent" || incoming === "received_agent") return "received_agent";
  if (existing === "delivery_failed" || incoming === "delivery_failed") return "delivery_failed";
  if (existing === "delivery_unknown" || incoming === "delivery_unknown") {
    return "delivery_unknown";
  }
  return incoming ?? existing;
}

function canonicalBlocksEqual(left: AgentBlockData, right: AgentBlockData): boolean {
  return (
    left.id === right.id &&
    left.content === right.content &&
    left.messageDbId === right.messageDbId &&
    left.messageUuid === right.messageUuid &&
    left.createdAt === right.createdAt &&
    originsEqual(left.origin, right.origin) &&
    left.promptDeliveryState === right.promptDeliveryState &&
    left.receivedThrough === right.receivedThrough
  );
}

function originsEqual(left: AgentBlockData["origin"], right: AgentBlockData["origin"]): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.originKind === right.originKind &&
    left.sourceSessionId === right.sourceSessionId &&
    left.sourceFeatureId === right.sourceFeatureId &&
    left.sourceProjectId === right.sourceProjectId &&
    left.sourceMessageId === right.sourceMessageId &&
    left.note === right.note &&
    left.createdAt === right.createdAt
  );
}
