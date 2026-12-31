import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { toastError } from "@/lib/api-errors";
import type { DisplayItem } from "@/types/agent-stream";
import { useScopedShortcut } from "@/hooks/useShortcut";
import {
  adjacentMarkIndex,
  markPositions,
  type MessageNavigatorDisplay,
  type UserMessageMark,
} from "@/lib/agent-message-navigator";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { jumpToRow, rowAtOffset } from "./message-navigator-scroll";
import { useSessionPromptMarks } from "./useSessionPromptMarks";
import {
  TOP_PROBE_PX,
  useVisibleMarks,
  type RowLookup,
  type VisibleMarks,
} from "./useVisibleMarks";

/** What the navigator needs from the session. */
export interface MessageNavigatorControls {
  transcript: TranscriptScroll;
  /**
   * Loads one unloaded prompt and the start of its turn in a single request;
   * resolves with whether the prompt is now in the transcript.
   */
  loadPromptTurn: (messageDbId: number) => Promise<boolean>;
  /** Which reading aids to show: the rail (and its shortcuts), its range, the sticky prompt. */
  display: MessageNavigatorDisplay;
}

interface UseMessageNavigatorArgs {
  items: readonly DisplayItem[];
  controls: MessageNavigatorControls;
  /** Agent tab focused — gates the ⌥↑ / ⌥↓ shortcuts. */
  shortcutsEnabled: boolean;
}

export interface MessageNavigatorState extends VisibleMarks {
  marks: UserMessageMark[];
  /** Key of a prompt whose turn is being loaded before the jump. */
  pendingKey: string | null;
  /** True when the session has unloaded older history on the server. */
  hasMoreHistory: boolean;
  /** True while the full server prompt list is being loaded. */
  isLoadingPrompts: boolean;
  /** Tries the full prompt list again, if it could not be loaded. */
  retryPrompts: () => void;
  jumpTo: (index: number) => void;
}

/**
 * The rows by key and the history gaps' rows, built on first use: `items`
 * changes on every streaming delta, but rows are only looked up on scroll and
 * on ⌥↑ / ⌥↓.
 */
function useRowLookup(items: readonly DisplayItem[]): () => RowLookup {
  return useMemo(() => {
    let lookup: RowLookup | null = null;
    return () =>
      (lookup ??= {
        byKey: new Map(
          items.flatMap((item, row) => (item.kind === "gap" ? [] : [[item.key, row]])),
        ),
        gapRows: items.flatMap((item, row) => (item.kind === "gap" ? [row] : [])),
      });
  }, [items]);
}

/**
 * Jumps to a prompt. One still in unloaded history is marked pending while its
 * turn loads; the jump runs once the prompt has a row.
 */
function useJumpToMark(
  marks: UserMessageMark[],
  { transcript, loadPromptTurn }: MessageNavigatorControls,
) {
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  // Mirrors `pendingKey` for async callbacks: a settled load only acts if its
  // prompt is still the pending one (not cancelled, nor replaced by another).
  const pendingRef = useRef<string | null>(null);
  const setPending = useCallback((key: string | null): void => {
    pendingRef.current = key;
    setPendingKey(key);
  }, []);

  const scrollToMark = useCallback(
    ({ rowKey }: UserMessageMark): void => {
      if (rowKey !== null) jumpToRow({ transcript, rowKey });
    },
    [transcript],
  );

  const loadThenJump = useCallback(
    (key: string, messageDbId: number): void => {
      const fail = (report: () => void): void => {
        if (pendingRef.current !== key) return;
        setPending(null);
        report();
      };
      setPending(key);
      loadPromptTurn(messageDbId).then(
        (found) => {
          if (!found)
            fail(() =>
              toast.error(
                translateUi(
                  "conversation.stream.useMessageNavigator.thatMessageIsNoLongerInThe",
                  "That message is no longer in the conversation.",
                ),
              ),
            );
        },
        (error: unknown) =>
          fail(() =>
            toastError(
              error,
              translateUi(
                "conversation.stream.useMessageNavigator.couldNotLoadThatMessage",
                "Could not load that message",
              ),
            ),
          ),
      );
    },
    [loadPromptTurn, setPending],
  );

  const jumpTo = useCallback(
    (index: number): void => {
      const mark = marks[index];
      if (!mark) return;
      if (mark.rowIndex !== null) {
        setPending(null);
        scrollToMark(mark);
      } else if (pendingRef.current === mark.key) {
        // Clicking the prompt being loaded again calls the load off.
        setPending(null);
      } else if (mark.messageDbId !== undefined) {
        loadThenJump(mark.key, mark.messageDbId);
      }
    },
    [marks, loadThenJump, scrollToMark, setPending],
  );

  // The loaded turn reaches the marks a render later: jump once it has a row.
  useEffect(() => {
    if (pendingKey === null) return;
    const mark = marks.find((candidate) => candidate.key === pendingKey);
    if (mark?.rowIndex === null) return;
    setPending(null);
    if (mark) scrollToMark(mark);
  }, [pendingKey, marks, scrollToMark, setPending]);

  return { jumpTo, pendingKey };
}

function crossesGap(items: readonly DisplayItem[], fromRow: number, toRow: number): boolean {
  const start = Math.min(fromRow, toRow);
  const end = Math.max(fromRow, toRow);
  for (let i = start + 1; i < end; i += 1) {
    if (items[i]?.kind === "gap") return true;
  }
  return false;
}

export function useMessageNavigator({
  items,
  controls,
  shortcutsEnabled,
}: UseMessageNavigatorArgs): MessageNavigatorState {
  const { marks, hasMoreHistory, isLoadingPrompts, hasServerPrompts, retryPrompts } =
    useSessionPromptMarks(items);
  const { transcript } = controls;
  const rowLookup = useRowLookup(items);
  const visible = useVisibleMarks(marks, rowLookup, transcript);
  const { jumpTo, pendingKey } = useJumpToMark(marks, controls);
  const pendingDirectionRef = useRef<-1 | 1 | null>(null);

  const adjacentTarget = useCallback(
    (direction: -1 | 1): { row: number; target: number } | null => {
      const { scroller } = transcript;
      if (!scroller) return null;
      const { byKey, gapRows } = rowLookup();
      const row = rowAtOffset(scroller, byKey, TOP_PROBE_PX);
      if (row === null) return null;
      return { row, target: adjacentMarkIndex(markPositions(marks, gapRows), row, direction) };
    },
    [marks, rowLookup, transcript],
  );

  const jumpAdjacent = useCallback(
    (direction: -1 | 1): void => {
      const needsServerHistory = hasMoreHistory && !hasServerPrompts;
      if (needsServerHistory) retryPrompts();
      const found = adjacentTarget(direction);
      if (!found) return;
      const { row, target } = found;
      const targetRow = target >= 0 ? marks[target]?.rowIndex : null;
      // Do not jump across an unloaded history gap to a far anchor (e.g. prompt
      // #1) before `/prompts` arrives: wait for the full prompt list instead.
      const skipsUnloadedGap =
        needsServerHistory &&
        (target < 0 || (targetRow != null && crossesGap(items, row, targetRow)));
      if (skipsUnloadedGap) {
        pendingDirectionRef.current = direction;
        return;
      }
      if (target >= 0) {
        pendingDirectionRef.current = null;
        jumpTo(target);
      }
    },
    [adjacentTarget, hasMoreHistory, hasServerPrompts, items, jumpTo, marks, retryPrompts],
  );

  // If ⌥↑ / ⌥↓ hit an unloaded history gap while `/prompts` was loading, finish
  // the jump as soon as the prompt list arrives.
  useEffect(() => {
    const direction = pendingDirectionRef.current;
    if (direction === null || !hasServerPrompts) return;
    pendingDirectionRef.current = null;
    const found = adjacentTarget(direction);
    if (found && found.target >= 0) jumpTo(found.target);
  }, [adjacentTarget, hasServerPrompts, jumpTo]);

  const shortcutOptions = {
    // The shortcuts belong to the rail: with only the sticky prompt shown they stay free.
    enabled: shortcutsEnabled && controls.display.rail && (marks.length > 0 || hasMoreHistory),
    preventDefault: true,
  };
  useScopedShortcut("agent-previous-message", () => jumpAdjacent(-1), "agent", shortcutOptions);
  useScopedShortcut("agent-next-message", () => jumpAdjacent(1), "agent", shortcutOptions);

  return useMemo(
    () => ({
      marks,
      ...visible,
      pendingKey,
      hasMoreHistory,
      isLoadingPrompts,
      retryPrompts,
      jumpTo,
    }),
    [marks, visible, pendingKey, hasMoreHistory, isLoadingPrompts, retryPrompts, jumpTo],
  );
}
