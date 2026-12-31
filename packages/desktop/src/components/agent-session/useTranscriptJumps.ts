import { useCallback, useMemo } from "react";
import type { DisplayRowMode } from "@/types/agent-stream";
import type { AgentSessionProps } from "./types";
import type { MessageNavigatorControls } from "./useMessageNavigator";
import type { UseAgentSessionScrollResult } from "./useAgentSessionScroll";
import { useMessageNavigatorDisplay } from "./useMessageNavigatorDisplay";

export interface TranscriptJumps {
  /** The prompt rail's controls; null while it is off or the agent tab is not in use. */
  messageNavigator: MessageNavigatorControls | null;
  /** Whether the rail keeps its lane beside the rows, drawn or not. */
  railLane: boolean;
  /** Loads a message still in unloaded history; null when this session can't. */
  loadMessage: ((messageId: number) => Promise<boolean>) | null;
}

/** Of a transcript shown whole and read-only: nothing leads anywhere in it. */
export const NO_TRANSCRIPT_JUMPS: TranscriptJumps = {
  messageNavigator: null,
  railLane: false,
  loadMessage: null,
};

/** What reaches a message anywhere in the conversation, loaded or not. */
export function useTranscriptJumps(
  { onLoadPromptTurn, agentTabActive = true }: AgentSessionProps,
  { transcript, holdHistoryFills }: UseAgentSessionScrollResult,
  { summaryMode, compactMode }: Required<DisplayRowMode>,
): TranscriptJumps {
  const display = useMessageNavigatorDisplay();
  const loadMessage = useCallback(
    async (messageId: number): Promise<boolean> => {
      if (!onLoadPromptTurn) return false;
      // No gap fill may move the message's gap while its turn loads.
      const release = holdHistoryFills();
      return onLoadPromptTurn(messageId, { summaryMode, compactMode }).finally(release);
    },
    [compactMode, holdHistoryFills, onLoadPromptTurn, summaryMode],
  );
  const canLoad = onLoadPromptTurn !== undefined;
  const messageNavigator = useMemo(() => {
    // A hidden agent tab keeps streaming: skip the navigator's per-delta work there.
    const shown = display.rail || display.stickyPrompt;
    if (!shown || !agentTabActive || !canLoad) return null;
    return { transcript, loadPromptTurn: loadMessage, display };
  }, [agentTabActive, canLoad, display, loadMessage, transcript]);
  return useMemo(
    () => ({
      messageNavigator,
      // Kept while the navigator is off (another tab, another pane in use): the text
      // stays wrapped as it was.
      railLane: display.rail && canLoad,
      loadMessage: canLoad ? loadMessage : null,
    }),
    [canLoad, display.rail, loadMessage, messageNavigator],
  );
}
