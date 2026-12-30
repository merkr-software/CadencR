import { useRef } from "react";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * Id of the block stream chunks go to, or null when none can: the last
 * displayed block, or the one above the prompts that end the transcript. A
 * prompt sent mid-turn waits under a reply that keeps growing; without its
 * flag, that reply is parsed and mounted again in full on every chunk.
 *
 * The agent also counts as working from the moment a prompt is sent, when what
 * stands above it is the previous turn's reply. The order of the blocks cannot
 * tell them apart, so a reply seen at rest, or first seen above a prompt (a
 * conversation opened mid-turn), counts as settled until its content changes.
 */
export function useStreamingBlockId(
  blocks: readonly AgentBlockData[],
  isStreaming: boolean,
): string | null {
  /** The settled reply, null when there was none; undefined before any block showed. */
  const settledRef = useRef<AgentBlockData | null | undefined>(undefined);
  const last = blocks.at(-1);
  if (last === undefined) return null;
  const promptsBelow = last.type === "user_message";
  const reply = promptsBelow ? blocks.findLast((block) => block.type !== "user_message") : last;
  if (!isStreaming) {
    settledRef.current = reply ?? null;
    return null;
  }
  if (settledRef.current === undefined) settledRef.current = (promptsBelow && reply) || null;
  if (!promptsBelow) return last.id;
  const settled = settledRef.current;
  const live = reply && (reply.id !== settled?.id || reply.content !== settled.content);
  return live ? reply.id : null;
}
