import type { BlockMutation, ParserSignals, StreamingState } from "./ws-message-processing-core";
import { blockIdFromAgentMessage } from "./ws-message-identity";
import { isRecord, nextSyntheticBlockId } from "./ws-message-processing-utils";

/** Log system messages; `compact_boundary` produces the visible divider. */
export function processSystemMessage(
  msg: Record<string, unknown>,
  state: StreamingState,
  signals: ParserSignals,
): BlockMutation[] {
  const subtype = typeof msg.subtype === "string" ? msg.subtype : "(unknown)";
  console.info(`[AGENT-SYSTEM] ${subtype}`, msg);

  if (subtype !== "compact_boundary") return [];

  signals.compactBoundaryObserved = true;

  const metadata = isRecord(msg.compact_metadata) ? msg.compact_metadata : undefined;
  signals.compactBoundaryTrigger = typeof metadata?.trigger === "string" ? metadata.trigger : null;
  const content = metadata ? JSON.stringify(metadata) : "";

  return [
    {
      action: "append",
      block: {
        // The saved row's id: a resync reads this same divider back.
        id: blockIdFromAgentMessage(msg) ?? nextSyntheticBlockId(state, "ws-compact"),
        type: "compact_divider",
        content,
        createdAt: new Date().toISOString(),
      },
    },
  ];
}
