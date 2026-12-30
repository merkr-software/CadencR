import {
  applySubagentRunPush,
  invalidateFeatureSubagents,
  refreshFeatureSubagentsAfterTurn,
} from "@/hooks/useFeatureSubagents";
import { markSubagentCarrier } from "@/lib/subagents/subagent-carriers";
import { isSubagentCarrier } from "@/lib/tool-display-policy";
import type { StoreAccessors } from "./ws-envelope-types";
import { blocksPatchWithDerived } from "./ws-message-processing";
import { updateSession } from "./ws-session-types";

type SessionActionHandler = (ctx: StoreAccessors, sessionId: string, payload: unknown) => void;

/** `session.subagent_updated`: the backend registry changed one sub-agent. */
export function handleSubagentUpdated(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const featureId = ctx.get().sessions[sessionId]?.featureId;
  if (featureId == null) return;
  const run = applySubagentRunPush(featureId, payload);
  if (!run) {
    console.warn("[ws-session] invalid subagent_updated payload; refetching", payload);
    invalidateFeatureSubagents(featureId);
    return;
  }
  registerSubagentCarrier(ctx, sessionId, run.toolUseId);
}

/** Turn the held call of a registered run into its carrier, once. */
function registerSubagentCarrier(ctx: StoreAccessors, sessionId: string, toolUseId: string): void {
  const session = ctx.get().sessions[sessionId];
  // Runs are pushed every second while they work: this lookup is all most cost.
  const call = session?.streamingState.toolUseIdToBlock.get(toolUseId);
  if (!session || !call || isSubagentCarrier(call)) return;
  const blocks = markSubagentCarrier(session.blocks, toolUseId);
  ctx.set(
    updateSession(ctx.get(), sessionId, blocksPatchWithDerived(session.streamingState, blocks)),
  );
}

/**
 * A turn's end settles its sub-agents' transcript counts; refetch the list
 * (only where something shows it) after the turn handler ran, when one of
 * them changed.
 */
export function handleTurnEndWithSubagents(handler: SessionActionHandler): SessionActionHandler {
  return (ctx, sessionId, payload) => {
    handler(ctx, sessionId, payload);
    const featureId = ctx.get().sessions[sessionId]?.featureId;
    if (featureId != null) refreshFeatureSubagentsAfterTurn(featureId);
  };
}
