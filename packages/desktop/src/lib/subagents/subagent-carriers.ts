/**
 * Calls the backend's sub-agent registry names after they were drawn as
 * ordinary tool calls. A dispatch tool is a carrier from its first event, by
 * name; a skill only turns out to run in a sub-agent once the registry says so.
 */
import { isSubagentCarrier } from "@/lib/tool-display-policy";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * The blocks with the call of a registered run its carrier: it holds its sub-agent's rows and its
 * own result, wherever they had landed while it was an ordinary call.
 */
export function markSubagentCarrier(blocks: AgentBlockData[], toolUseId: string): AgentBlockData[] {
  const rows: AgentBlockData[] = [];
  const rest = mapTree(blocks, (block) => {
    if (block.type === "tool_result" && block.toolUseId === toolUseId) {
      rows.push({ ...block, parentToolUseId: toolUseId, subagent: true });
      return null;
    }
    if (block.parentToolUseId !== toolUseId) return block;
    rows.push(block);
    return null;
  });
  return mapTree(rest, (block) =>
    block.type === "tool_call" && block.toolUseId === toolUseId
      ? { ...block, subagent: true, childBlocks: [...(block.childBlocks ?? []), ...rows] }
      : block,
  );
}

/**
 * The held blocks with the carriers a persisted copy knows of, for a client that
 * missed the push naming them. Runs before the two are merged, so the rows a
 * card gathers meet their persisted copies inside it.
 */
export function adoptSubagentCarriers(
  held: AgentBlockData[],
  persisted: AgentBlockData[],
): AgentBlockData[] {
  const registered = new Set<string>();
  visitCalls(persisted, (call, id) => {
    if (call.subagent) registered.add(id);
  });
  if (registered.size === 0) return held;
  const missed: string[] = [];
  visitCalls(held, (call, id) => {
    if (registered.has(id) && !isSubagentCarrier(call)) missed.push(id);
  });
  return missed.reduce(markSubagentCarrier, held);
}

function visitCalls(
  blocks: AgentBlockData[],
  visit: (call: AgentBlockData, toolUseId: string) => void,
): void {
  for (const block of blocks) {
    if (block.type === "tool_call" && block.toolUseId) visit(block, block.toolUseId);
    if (block.childBlocks) visitCalls(block.childBlocks, visit);
  }
}

/** Map or drop (`null`) blocks at any depth; what did not change keeps its reference. */
function mapTree(
  blocks: AgentBlockData[],
  map: (block: AgentBlockData) => AgentBlockData | null,
): AgentBlockData[] {
  let changed = false;
  const next: AgentBlockData[] = [];
  for (const block of blocks) {
    const mapped = map(block);
    const children = mapped?.childBlocks && mapTree(mapped.childBlocks, map);
    const result =
      mapped && children !== mapped.childBlocks ? { ...mapped, childBlocks: children } : mapped;
    if (result !== block) changed = true;
    if (result) next.push(result);
  }
  return changed ? next : blocks;
}
