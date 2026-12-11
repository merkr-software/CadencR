import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { markIndexAtRow, markPositions, type UserMessageMark } from "@/lib/agent-message-navigator";
import { focusLineOffset, JUMP_TOP_OFFSET_PX, rowsAtOffsets } from "./message-navigator-scroll";
import { STREAM_BOTTOM_GAP_PX } from "./stream-fade";

/**
 * Probe just below where a jump parks a prompt: the turn crossing it is the one
 * at the top of the view, which ⌥↑ / ⌥↓ step from (⌥↑ skips the prompt already
 * sitting there). A line further down misattributes short turns to the next
 * prompt. The rail's lit tick follows `focusLineOffset`, which starts here.
 */
export const TOP_PROBE_PX = JUMP_TOP_OFFSET_PX + 4;

/** Which prompts' turns are on screen, as indexes into the marks (-1: none). */
export interface VisibleMarks {
  /** The turn being read (`focusLineOffset`): lit on the rail. */
  activeIndex: number;
  /** The turn at the top of the view: the one the sticky prompt recalls. */
  topIndex: number;
  /** The turn at the bottom of the view. */
  bottomIndex: number;
  /** The top turn's prompt has scrolled out above the view (or isn't mounted). */
  topPromptHidden: boolean;
}

const NO_VISIBLE_MARKS: VisibleMarks = {
  activeIndex: -1,
  topIndex: -1,
  bottomIndex: -1,
  topPromptHidden: false,
};

function sameVisibleMarks(a: VisibleMarks, b: VisibleMarks): boolean {
  return (
    a.activeIndex === b.activeIndex &&
    a.topIndex === b.topIndex &&
    a.bottomIndex === b.bottomIndex &&
    a.topPromptHidden === b.topPromptHidden
  );
}

/** The loaded rows: each block's row, and the history gaps' rows in order. */
export interface RowLookup {
  byBlockId: ReadonlyMap<string, number>;
  gapRows: readonly number[];
}

/** The prompts' turns on screen, measured from the mounted rows. */
function measureVisibleMarks(
  scroller: HTMLElement,
  marks: readonly UserMessageMark[],
  { byBlockId, gapRows }: RowLookup,
): VisibleMarks {
  // The footer's empty gap holds no row: probe the last row above it.
  const bottomInset = STREAM_BOTTOM_GAP_PX + 1;
  const [focusRow, topRow, bottomRow] = rowsAtOffsets(scroller, byBlockId, [
    focusLineOffset(scroller, TOP_PROBE_PX, bottomInset),
    TOP_PROBE_PX,
    Math.max(TOP_PROBE_PX, scroller.clientHeight - bottomInset),
  ]);
  const positions = markPositions(marks, gapRows);
  const markAt = (row: number | null | undefined): number =>
    row == null ? -1 : markIndexAtRow(positions, row);
  const topIndex = markAt(topRow);
  const topRowIndex = marks[topIndex]?.rowIndex;
  return {
    activeIndex: markAt(focusRow),
    topIndex,
    bottomIndex: markAt(bottomRow),
    // The top probe crosses the first row still reaching under the line a jump
    // parks a prompt beneath: a prompt on an earlier row (or not loaded) has
    // scrolled away, and the sticky prompt stands in for it.
    topPromptHidden:
      topIndex >= 0 && topRow != null && (topRowIndex == null || topRowIndex < topRow),
  };
}

/** Tracks which prompts' turns are on screen, re-evaluated per scroll frame. */
export function useVisibleMarks(
  marks: UserMessageMark[],
  rowLookup: () => RowLookup,
  scrollerRef: RefObject<HTMLElement | null>,
): VisibleMarks {
  const [visible, setVisible] = useState<VisibleMarks>(NO_VISIBLE_MARKS);
  const inputsRef = useRef({ marks, rowLookup });
  inputsRef.current = { marks, rowLookup };

  const measure = useCallback((): void => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const { marks: currentMarks, rowLookup: rows } = inputsRef.current;
    const next = measureVisibleMarks(scroller, currentMarks, rows());
    // Same answer, same object: the rail and the sticky prompt skip the render.
    setVisible((previous) => (sameVisibleMarks(previous, next) ? previous : next));
  }, [scrollerRef]);

  // Captured at the document rather than bound to the scroller: Virtuoso hands
  // its scroller over in its own effects, which run after this one, so the
  // element is not there yet when we subscribe.
  useEffect(() => {
    let raf = 0;
    const onScroll = (event: Event): void => {
      if (raf || event.target !== scrollerRef.current) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      if (raf) cancelAnimationFrame(raf);
    };
  }, [measure, scrollerRef]);

  // A new prompt (or a history page) shifts rows without a scroll event.
  useEffect(() => {
    const raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [marks, measure]);

  return visible;
}
