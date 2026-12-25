import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { NO_HISTORY_GAPS } from "@/stores/ws-history-gaps";
import type { HistoryGap } from "@/types/agent-stream";
import {
  type FillHistoryGap,
  type HistoryGapStatus,
  useHistoryGapFiller,
} from "./useHistoryGapFiller";

interface UseAgentSessionScrollOptions {
  conversationKey: string | null;
  /** The agent is at work, writing the transcript: its output glides into view as it lands. */
  liveOutput: boolean;
  /** Saved history not loaded yet; each gap's row fills as it nears the view. */
  historyGaps?: HistoryGap[];
  onFillGap?: FillHistoryGap;
}

export interface UseAgentSessionScrollResult {
  /** The transcript's scroll owner, which the list attaches to. */
  transcript: TranscriptScroll;
  /** The view follows the end of the conversation. */
  autoScrollEnabled: boolean;
  /** Which history gap is loading or failed, for the gap rows to show. */
  historyGapStatus: HistoryGapStatus;
  /** Holds history gap loading (a prompt's turn loading ahead of a jump); returns the release. */
  holdHistoryFills: () => () => void;
  scrollToBottom: () => void;
}

/** A session's transcript scroll (`TranscriptScroll`) and the history loading that follows it. */
export function useAgentSessionScroll(
  options: UseAgentSessionScrollOptions,
): UseAgentSessionScrollResult {
  const liveOutputRef = useRef(options.liveOutput);
  liveOutputRef.current = options.liveOutput;
  const [transcript] = useState(() => new TranscriptScroll(() => liveOutputRef.current));
  const autoScrollEnabled = useSyncExternalStore(
    transcript.subscribeFollowing,
    transcript.isFollowing,
  );

  const { conversationKey } = options;
  const shownConversation = useRef(conversationKey);
  useLayoutEffect(() => {
    if (shownConversation.current === conversationKey) return;
    shownConversation.current = conversationKey;
    transcript.reset();
  }, [conversationKey, transcript]);

  const gaps = useHistoryGapFiller({
    transcript,
    conversationKey,
    historyGaps: options.historyGaps ?? NO_HISTORY_GAPS,
    onFillGap: options.onFillGap,
  });
  useEffect(() => transcript.subscribeScroll(gaps.onScroll), [gaps.onScroll, transcript]);

  return useMemo(
    () => ({
      transcript,
      autoScrollEnabled,
      historyGapStatus: gaps.status,
      holdHistoryFills: gaps.hold,
      scrollToBottom: transcript.scrollToEnd,
    }),
    [autoScrollEnabled, gaps.hold, gaps.status, transcript],
  );
}
