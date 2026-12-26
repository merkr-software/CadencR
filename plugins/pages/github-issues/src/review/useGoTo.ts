import { useCallback, useEffect, useRef, useState, type RefObject, type UIEvent } from "react";
import { flushSync } from "react-dom";

const PLACED_WITHIN_MS = 3_000;

export interface GoTo {
  scroller: RefObject<HTMLDivElement | null>;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  /** The file at the top of the screen. */
  current: string | null;
  /** The file to draw at once, because something in it is being gone to. */
  wanted: string | null;
  /** Shows a file, or what `selector` finds in it. */
  go: (path: string, selector?: string) => void;
}

/** Moves in the long page of files, and says where the reader is. */
export function useGoTo(first: string | null): GoTo {
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  const frame = useRef(0);
  const landing = useRef(0);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      cancelAnimationFrame(landing.current);
    },
    [],
  );

  const onScroll = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const box = scroller.current?.getBoundingClientRect();
      if (!box) return;
      const under = document.elementFromPoint(box.left + box.width / 2, box.top + 28);
      const path = under?.closest<HTMLElement>("[data-file]")?.dataset.file;
      if (path) setCurrent(path);
    });
  }, []);

  const go = useCallback((path: string, selector?: string) => {
    flushSync(() => setWanted(path));
    const file = scroller.current?.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`);
    const note = selector ? file?.querySelector<HTMLElement>(selector) : null;
    cancelAnimationFrame(landing.current);
    file?.scrollIntoView({ block: "start" });
    if (note)
      whenPlaced(note, landing, () => {
        note.scrollIntoView({ block: "center" });
        flash(note);
      });
    setCurrent(path);
    setWanted(null);
  }, []);
  return { scroller, onScroll, current: current ?? first, wanted, go };
}

/** A file's lines are drawn a moment after the file: a note has no place until then. */
function whenPlaced(note: HTMLElement, frame: { current: number }, then: () => void): void {
  const until = performance.now() + PLACED_WITHIN_MS;
  const look = (): void => {
    if (note.getClientRects().length > 0) then();
    else if (performance.now() < until) frame.current = requestAnimationFrame(look);
  };
  look();
}

/** Shows which one was gone to, among several on screen. */
function flash(element: HTMLElement): void {
  if (typeof element.animate !== "function") return;
  element.animate(
    [{ outline: "2px solid var(--color-primary)" }, { outline: "2px solid transparent" }],
    { duration: 900, easing: "ease-out" },
  );
}
