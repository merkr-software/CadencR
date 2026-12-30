import type { AgentBlockData } from "@/types/agent-block";
import type { PromptDeliveryState } from "@/types/agent";

import { blockMessageDbId } from "./ws-message-identity";

export interface TailPromptTurnBoundary {
  blocks: AgentBlockData[];
  shouldTrim: boolean;
}

/**
 * Keep provider-unacknowledged steering prompts after every streamed block.
 * Their canonical DB row is persisted at send time, but their transcript slot
 * is not final until the provider replays them into the agent turn.
 */
export function movePendingPromptBlocksToTail(blocks: AgentBlockData[]): AgentBlockData[] {
  const firstPending = blocks.findIndex(isPendingPromptBlock);
  if (firstPending === -1 || pendingBlocksAlreadyAtTail(blocks, firstPending)) {
    return blocks;
  }
  const stable: AgentBlockData[] = [];
  const pending: AgentBlockData[] = [];
  for (const block of blocks) {
    (isPendingPromptBlock(block) ? pending : stable).push(block);
  }
  return [...stable, ...pending];
}

/**
 * Put each prompt sent while the agent worked below what the agent wrote before
 * taking it in. Its row dates from the send, so saved history alone would show
 * it earlier than the live transcript did. The backend cuts a rewind or a fork
 * in the same order (`sessions/reading_order.rs`).
 */
export function placeReceivedPrompts(blocks: AgentBlockData[]): AgentBlockData[] {
  if (!blocks.some((block) => block.receivedThrough !== undefined)) return blocks;
  const displaced = displacedPrompts(blocks);
  const places = new Map(displaced.map((prompt) => [prompt.block, prompt]));
  const placed = displaced.reduce((rows, prompt) => placePrompt(rows, prompt, places), blocks);
  return placed.every((block, index) => block === blocks[index]) ? blocks : placed;
}

interface PlacedPrompt {
  block: AgentBlockData;
  id: number;
  /** The last message id that reads before it. */
  through: number;
}

/**
 * The prompts that read below rows written after them, in reading order. One
 * without a receipt stays after those sent earlier. A pending one has no place
 * yet.
 */
function displacedPrompts(blocks: AgentBlockData[]): PlacedPrompt[] {
  const prompts = blocks
    .flatMap((block) => {
      const id = blockMessageDbId(block);
      if (id === null || block.type !== "user_message" || isPendingPromptBlock(block)) return [];
      return [{ block, id }];
    })
    .sort((left, right) => left.id - right.id);
  let reached = 0;
  return prompts
    .map(({ block, id }) => {
      const through = Math.max(id, block.receivedThrough ?? reached);
      reached = Math.max(reached, block.receivedThrough ?? 0);
      return { block, id, through };
    })
    .filter(({ id, through }) => through > id)
    .sort((left, right) => left.through - right.through || left.id - right.id);
}

/** `prompt` in its place, or `blocks` itself when it stands there already. */
function placePrompt(
  blocks: AgentBlockData[],
  prompt: PlacedPrompt,
  places: ReadonlyMap<AgentBlockData, PlacedPrompt>,
): AgentBlockData[] {
  let index = -1;
  let lastBefore = -1;
  let firstAfter = blocks.length;
  let isPastItsAnswer = false;
  for (const [position, block] of blocks.entries()) {
    if (block === prompt.block) {
      index = position;
      continue;
    }
    const isBefore = readsBefore(block, prompt, places);
    if (isBefore === false) {
      firstAfter = Math.min(firstAfter, position);
      isPastItsAnswer ||= block.type !== "user_message";
    }
    // One without a receipt may be held down there by the live view: it says
    // nothing of where the others stand.
    const isStray = isPastItsAnswer && isUnreceipted(block);
    if (isBefore === true && !isStray) lastBefore = position;
  }
  // Without a receipt its place is only the earliest one: the live view may
  // hold it further down, where the agent took it in.
  const isTooLow = index > firstAfter && !isUnreceipted(prompt.block);
  if (index > lastBefore && !isTooLow) return blocks;
  const others = blocks.filter((block) => block !== prompt.block);
  const target = index < lastBefore ? lastBefore : lastBefore + 1;
  return [...others.slice(0, target), prompt.block, ...others.slice(target)];
}

function isUnreceipted(block: AgentBlockData): boolean {
  return block.type === "user_message" && block.receivedThrough === undefined;
}

/** Null for a row without a place to compare: a live one, or a pending prompt. */
function readsBefore(
  block: AgentBlockData,
  prompt: PlacedPrompt,
  places: ReadonlyMap<AgentBlockData, PlacedPrompt>,
): boolean | null {
  const id = blockMessageDbId(block);
  if (id === null || isPendingPromptBlock(block)) return null;
  if (block.type !== "user_message") return id <= prompt.through;
  const through = places.get(block)?.through ?? id;
  return through === prompt.through ? id < prompt.id : through < prompt.through;
}

/** Return the insertion point immediately before an already-canonical pending suffix. */
export function pendingPromptTailStartIndex(blocks: AgentBlockData[]): number {
  let index = blocks.length;
  while (index > 0 && isPendingPromptBlock(blocks[index - 1])) {
    index -= 1;
  }
  return index;
}

/** Re-fetch pending receipts whose saved rows precede the reconnect cursor. */
export function pendingPromptFetchCursor(
  blocks: AgentBlockData[],
  confirmedCursor: number,
): number {
  let cursor = confirmedCursor;
  for (const block of blocks) {
    if (block.type !== "user_message" || block.promptDeliveryState !== "pending_agent") continue;
    const messageId = blockMessageDbId(block);
    if (messageId != null) cursor = Math.min(cursor, messageId - 1);
  }
  return Math.max(0, cursor);
}

export function markPromptReceived(
  blocks: AgentBlockData[],
  messageUuid: string,
): AgentBlockData[] {
  return markPromptsReceived(blocks, [messageUuid]);
}

/** Resolve acknowledged prompts without changing canonical transcript order. */
export function markPromptsReceived(
  blocks: AgentBlockData[],
  messageUuids: readonly string[],
): AgentBlockData[] {
  return updatePromptDeliveryState(blocks, messageUuids, "received_agent");
}

export function markPromptDeliveryFailed(
  blocks: AgentBlockData[],
  messageUuid: string,
): AgentBlockData[] {
  return updatePromptDeliveryState(blocks, [messageUuid], "delivery_failed");
}

export function markPendingPromptsUnknown(blocks: AgentBlockData[]): AgentBlockData[] {
  return updatePendingPromptDeliveryState(blocks, "delivery_unknown");
}

export function markPendingPromptsFailed(blocks: AgentBlockData[]): AgentBlockData[] {
  return updatePendingPromptDeliveryState(blocks, "delivery_failed");
}

function updatePendingPromptDeliveryState(
  blocks: AgentBlockData[],
  state: PromptDeliveryState,
): AgentBlockData[] {
  let changed = false;
  const next = blocks.map((block) => {
    if (!isPendingPromptBlock(block)) return block;
    changed = true;
    return { ...block, promptDeliveryState: state };
  });
  return changed ? next : blocks;
}

function updatePromptDeliveryState(
  blocks: AgentBlockData[],
  messageUuids: readonly string[],
  state: PromptDeliveryState,
): AgentBlockData[] {
  const identities = new Set(messageUuids);
  let changed = false;
  const next = blocks.map((block) => {
    const identity = block.messageUuid;
    if (!identity || !identities.has(identity) || block.promptDeliveryState === state) return block;
    changed = true;
    return { ...block, promptDeliveryState: state };
  });
  return changed ? next : blocks;
}

export function trimTailPromptTurnBoundary(blocks: AgentBlockData[]): TailPromptTurnBoundary {
  const promptIndex = lastPromptDeliveryBlockIndex(blocks);
  if (promptIndex === -1) {
    return { blocks, shouldTrim: false };
  }

  for (let index = promptIndex + 1; index < blocks.length; index += 1) {
    if (!isIgnorableTrailingPromptBlock(blocks[index])) {
      return { blocks, shouldTrim: false };
    }
  }

  return {
    blocks: promptIndex === blocks.length - 1 ? blocks : blocks.slice(0, promptIndex + 1),
    shouldTrim: true,
  };
}

function isPendingPromptBlock(block: AgentBlockData): boolean {
  return block.promptDeliveryState === "pending_agent";
}

function isPromptDeliveryBlock(block: AgentBlockData): boolean {
  return (
    block.type === "user_message" &&
    (block.promptDeliveryState === "pending_agent" ||
      block.promptDeliveryState === "received_agent" ||
      block.promptDeliveryState === "delivery_unknown" ||
      block.promptDeliveryState === "delivery_failed")
  );
}

function isIgnorableTrailingPromptBlock(block: AgentBlockData): boolean {
  return block.type === "turn_summary";
}

function lastPromptDeliveryBlockIndex(blocks: AgentBlockData[]): number {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (isIgnorableTrailingPromptBlock(block)) continue;
    return isPromptDeliveryBlock(block) ? index : -1;
  }
  return -1;
}

function pendingBlocksAlreadyAtTail(blocks: AgentBlockData[], firstPending: number): boolean {
  for (let index = firstPending; index < blocks.length; index += 1) {
    if (!isPendingPromptBlock(blocks[index])) return false;
  }
  return true;
}
