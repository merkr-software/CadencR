import { useMemo } from "react";
import { buildToolResultMap } from "@/lib/tool-results";
import type { AgentBlockData } from "@/types/agent-block";
import { buildDisplayItems, filterRenderableBlocks } from "@/lib/agent-stream-display";
import type { DisplayItem, HistoryGap } from "@/types/agent-stream";
import { NO_HISTORY_GAPS } from "@/stores/ws-history-gaps";
import { collapseTurnsToSummary } from "@/lib/agent-stream-summary";
import type { AgentVerbosityMode } from "@/lib/agent-verbosity";
import { EMPTY_VISUAL_CARRIER_INDEX, type VisualCarrierIndex } from "@/lib/visual-artifact";
import { useVisualCarrierIndex } from "@/components/visuals/visual-carrier-index";

export function useRootBlocks(
  blocks: AgentBlockData[],
  rootBlocks: AgentBlockData[] | undefined,
): AgentBlockData[] {
  return useMemo(
    () => rootBlocks ?? blocks.filter((block) => !block.parentToolUseId),
    [blocks, rootBlocks],
  );
}

export function useToolResultMap(
  blocks: AgentBlockData[],
  toolResultMap: Map<string, AgentBlockData> | undefined,
): Map<string, AgentBlockData> {
  const fallbackToolResultCount = useMemo(
    () =>
      toolResultMap
        ? 0
        : blocks.reduce((count, block) => count + (block.type === "tool_result" ? 1 : 0), 0),
    [blocks, toolResultMap],
  );
  const fallbackToolResultMap = useMemo(
    () => (toolResultMap ? new Map<string, AgentBlockData>() : buildToolResultMap(blocks)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: rebuild only when fallback result count changes
    [fallbackToolResultCount, toolResultMap],
  );
  return toolResultMap ?? fallbackToolResultMap;
}

function useAgentDisplayItems(
  rootBlocks: AgentBlockData[],
  summaryMode: boolean,
  turnActive: boolean | undefined,
  isStreaming: boolean | undefined,
  verbosityMode: AgentVerbosityMode,
  historyGaps: readonly HistoryGap[] = NO_HISTORY_GAPS,
  visuals: VisualCarrierIndex = EMPTY_VISUAL_CARRIER_INDEX,
): { displayBlocks: AgentBlockData[]; displayItems: DisplayItem[] } {
  const displayBlocks = useMemo(() => {
    const filtered = filterRenderableBlocks(rootBlocks);
    if (!summaryMode) return filtered;
    return collapseTurnsToSummary(filtered, {
      activeStreaming: turnActive ?? !!isStreaming,
      visuals,
    });
  }, [isStreaming, rootBlocks, summaryMode, turnActive, visuals]);
  const displayItems = useMemo(
    () =>
      buildDisplayItems(displayBlocks, {
        compact: verbosityMode === "compact",
        gaps: historyGaps,
        visuals,
      }),
    [displayBlocks, historyGaps, verbosityMode, visuals],
  );
  return useMemo(() => ({ displayBlocks, displayItems }), [displayBlocks, displayItems]);
}

interface AgentStreamRowsOptions {
  /** The store's incrementally kept root blocks; derived from `blocks` when absent. */
  rootBlocks: AgentBlockData[] | undefined;
  /** The store's incrementally kept results; derived from `blocks` when absent. */
  toolResultMap: Map<string, AgentBlockData> | undefined;
  summaryMode: boolean;
  turnActive: boolean | undefined;
  isStreaming: boolean | undefined;
  verbosityMode: AgentVerbosityMode;
  historyGaps: readonly HistoryGap[];
}

/**
 * Everything a stream's rows read, derived once per update: the display rows
 * of its root blocks, the tool results, and which visual calls draw their
 * visual — read from every block, sub-agents' included, since any later
 * version of a visual folds an earlier one.
 */
export function useAgentStreamRows(blocks: AgentBlockData[], options: AgentStreamRowsOptions) {
  const rootBlocks = useRootBlocks(blocks, options.rootBlocks);
  const toolResultMap = useToolResultMap(blocks, options.toolResultMap);
  const visuals = useVisualCarrierIndex(blocks, toolResultMap);
  const { displayBlocks, displayItems } = useAgentDisplayItems(
    rootBlocks,
    options.summaryMode,
    options.turnActive,
    options.isStreaming,
    options.verbosityMode,
    options.historyGaps,
    visuals,
  );
  return useMemo(
    () => ({ toolResultMap, visuals, displayBlocks, displayItems }),
    [displayBlocks, displayItems, toolResultMap, visuals],
  );
}
