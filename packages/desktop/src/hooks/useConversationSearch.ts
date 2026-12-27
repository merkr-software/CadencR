import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import {
  ConversationSearchIndex,
  ConversationSearchSnapshot,
} from "@/lib/conversation-search/incremental-index";
import type { ConversationMatch } from "@/lib/conversation-search/matches";
import {
  clearConversationHighlights,
  paintConversationHighlights,
  activeMatchScrollDelta,
} from "@/lib/conversation-search/highlight";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { useDebouncedValue } from "./useDebouncedValue";
import { useConversationSearchNavigation } from "./useConversationSearchNavigation";

const SEARCH_DEBOUNCE_MS = 100;
// A match can sit in folded content that opens for it, over a few frames: the
// occurrence is centered again on each.
const REPAINT_FRAMES = 8;

export interface ConversationSearchState {
  isOpen: boolean;
  query: string;
  matchCount: number;
  /** 1-based index of the active match for display, or 0 when there are none. */
  activeNumber: number;
  /** Bumped on every (re)open so the input can refocus + select. */
  focusNonce: number;
  /** The match the reader is on while the bar is open, so folded content can unfold. */
  activeMatch: ConversationMatch | null;
  /** The query `activeMatch` answers: `query` once typing pauses. */
  matchedQuery: string;
  setQuery: (next: string) => void;
  openSearch: () => void;
  closeSearch: () => void;
  next: () => void;
  prev: () => void;
}

interface UseConversationSearchArgs {
  items: readonly DisplayItem[];
  /**
   * Paired tool results, so Bash rows are searched on the same output they
   * render. Completed commands keep their output only on the result row — see
   * `blockSearchableText` in `lib/conversation-search/matches`.
   */
  toolResultMap?: ReadonlyMap<string, AgentBlockData>;
  transcript: TranscriptScroll;
}

interface PaintArgs {
  items: readonly DisplayItem[];
  transcript: TranscriptScroll;
  isOpen: boolean;
  query: string;
  matchCount: number;
  activeMatch: ConversationMatch | null;
}

/**
 * Paints search highlights over the virtualized stream and keeps the active
 * match scrolled into view. Highlighting is DOM-driven (only mounted rows can
 * be painted), so we repaint on scroll and across the frames a freshly mounted
 * row takes to unfold its match.
 */
function usePaintConversationMatches({
  items,
  transcript,
  isOpen,
  query,
  matchCount,
  activeMatch,
}: PaintArgs): void {
  const stateRef = useRef({ isOpen, query, activeMatch });
  stateRef.current = { isOpen, query, activeMatch };
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const targetRow = activeMatch?.rowIndex ?? -1;
  const targetBlock = activeMatch?.blockId ?? "";
  const targetOcc = activeMatch?.occurrenceInBlock ?? -1;

  const repaint = useCallback((): void => {
    const { scroller } = transcript;
    if (!scroller) return;
    const { isOpen: open, query: q, activeMatch: active } = stateRef.current;
    paintConversationHighlights(scroller, open ? q : "", active);
  }, [transcript]);

  // Repaint on any state change that affects what should be highlighted. Keyed
  // on the match count (not the array) so a fresh `matches` identity on every
  // streaming chunk doesn't trigger a full repaint; scroll/navigation repaints
  // cover row recycling.
  useEffect(
    () => repaint(),
    [repaint, isOpen, query, matchCount, targetRow, targetBlock, targetOcc],
  );

  // Bring the active match's row into view, then keep centering the exact
  // occurrence: a block taller than the viewport can still hide it.
  useEffect(() => {
    if (!isOpen || targetRow < 0) return;
    const { scroller } = transcript;
    if (!scroller) return;
    const rowMounted = scroller.querySelector(`[data-block-id="${CSS.escape(targetBlock)}"]`);
    const rowKey = itemsRef.current[targetRow]?.key;
    if (!rowMounted && rowKey !== undefined) transcript.showRow({ key: rowKey, at: "center" });
    // A mounted row only needs a frame to center the occurrence; a row
    // just mounted may still be unfolding it.
    const frameTarget = rowMounted ? 2 : REPAINT_FRAMES;
    let frames = 0;
    let raf = requestAnimationFrame(function tick() {
      if (transcript.scroller) {
        const { query, activeMatch } = stateRef.current;
        transcript.scrollBy(activeMatchScrollDelta(transcript.scroller, query, activeMatch));
        repaint();
      }
      frames += 1;
      if (frames < frameTarget) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, targetRow, targetBlock, targetOcc, repaint, transcript]);

  // Highlight ranges go stale as rows are unmounted — repaint on scroll.
  useEffect(() => {
    if (!isOpen) return;
    let raf = 0;
    const unsubscribe = transcript.subscribeScroll(() => {
      raf ||= requestAnimationFrame(() => {
        raf = 0;
        repaint();
      });
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
    };
  }, [isOpen, repaint, transcript]);

  // Clear highlights if the bar unmounts (e.g. tab switch) without closing.
  useEffect(() => () => clearConversationHighlights(), []);
}

/** The same object while the match is the same: every streamed chunk rebuilds the snapshot's. */
function useShownMatch(match: ConversationMatch | null): ConversationMatch | null {
  const { blockId, rowIndex, occurrenceInBlock } = match ?? {};
  return useMemo(
    () =>
      blockId === undefined || rowIndex === undefined || occurrenceInBlock === undefined
        ? null
        : { blockId, rowIndex, occurrenceInBlock },
    [blockId, rowIndex, occurrenceInBlock],
  );
}

/**
 * Drives the in-conversation find bar. Matches are computed from the in-memory
 * transcript (so off-screen rows count and navigate), while highlighting is
 * delegated to {@link usePaintConversationMatches}.
 */
export function useConversationSearch({
  items,
  toolResultMap,
  transcript,
}: UseConversationSearchArgs): ConversationSearchState {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusNonce, setFocusNonce] = useState(0);
  const searchIndexRef = useRef<ConversationSearchIndex | null>(null);
  if (!searchIndexRef.current) searchIndexRef.current = new ConversationSearchIndex();
  const searchIndex = searchIndexRef.current;

  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const snapshot = useMemo(
    () =>
      isOpen
        ? searchIndex.update(items, debouncedQuery, toolResultMap)
        : ConversationSearchSnapshot.empty,
    [isOpen, items, debouncedQuery, toolResultMap, searchIndex],
  );
  const { activeMatch, activeNumber, next, prev, reset } = useConversationSearchNavigation(
    snapshot,
    debouncedQuery,
  );

  usePaintConversationMatches({
    items,
    transcript,
    isOpen,
    query: debouncedQuery,
    matchCount: snapshot.matchCount,
    activeMatch,
  });

  useEffect(() => () => searchIndex.clear(), [searchIndex]);

  const openSearch = useCallback((): void => {
    setIsOpen(true);
    setFocusNonce((n) => n + 1);
  }, []);
  const closeSearch = useCallback((): void => {
    setIsOpen(false);
    setQuery("");
    reset();
    searchIndex.clear();
    clearConversationHighlights();
  }, [reset, searchIndex]);

  const shownMatch = useShownMatch(isOpen ? activeMatch : null);
  return useMemo(
    () => ({
      isOpen,
      query,
      matchCount: snapshot.matchCount,
      activeNumber,
      focusNonce,
      activeMatch: shownMatch,
      matchedQuery: debouncedQuery,
      setQuery,
      openSearch,
      closeSearch,
      next,
      prev,
    }),
    [
      isOpen,
      query,
      snapshot.matchCount,
      activeNumber,
      focusNonce,
      shownMatch,
      debouncedQuery,
      openSearch,
      closeSearch,
      next,
      prev,
    ],
  );
}
