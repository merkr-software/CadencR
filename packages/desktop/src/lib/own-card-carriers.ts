import type { AgentBlockData } from "@/types/agent-block";
import { isAgentCardCarrier } from "@/lib/spawned-session";
import { isVisualArtifactCarrier, type VisualCarrierIndex } from "@/lib/visual-artifact";

/**
 * A tool call the transcript draws as its own card in every verbosity mode,
 * never folded into a compact run or counted in a Summary recap: an agent it
 * launched (a sub-agent, a spawned conversation) or a visual it made — still
 * being written, the latest version or a superseded one. A visual call that
 * made no version (`visuals` says which) is an ordinary tool call.
 */
export function isOwnCardCarrier(
  block: Pick<AgentBlockData, "type" | "toolName" | "toolUseId">,
  visuals: VisualCarrierIndex,
): boolean {
  if (isAgentCardCarrier(block)) return true;
  if (!isVisualArtifactCarrier(block)) return false;
  return block.toolUseId === undefined || visuals.get(block.toolUseId) !== "no-visual";
}
