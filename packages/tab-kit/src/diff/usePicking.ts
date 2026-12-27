import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { FileDiffOptions, SelectedLineRange } from "@pierre/diffs";

import { numberOn, sideOf, type DiffHunk, type DiffLine, type DiffRange } from "./patch";

type CanPick = (range: DiffRange) => boolean;

interface Picking {
  picked: DiffRange | null;
  /** The keyboard moved it: who cannot see it is told. */
  byKeyboard: boolean;
  options: FileDiffOptions<number>;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

export const NO_PICKING: FileDiffOptions<number> = {};

/**
 * Picks lines: press a line number or the `+`, drag to take more, or with the
 * keyboard, arrows then C (Shift takes more).
 */
export function usePicking(
  hunks: DiffHunk[],
  canPick: CanPick,
  onPick: (range: DiffRange) => void,
  /** Height of what stays above the lines while the reader scrolls. */
  stickyTop: number,
): Picking {
  const [picked, setPicked] = useState<DiffRange | null>(null);
  const latest = useRef<DiffRange | null>(null);
  const keyboard = useRef<{ view: Element; by: 1 | -1 } | null>(null);
  const lines = useMemo(() => hunks.flatMap((hunk) => hunk.lines), [hunks]);
  const show = useCallback((next: DiffRange | null) => {
    latest.current = next;
    setPicked(next);
  }, []);
  // The library keeps the options it was given: they read what is current here.
  const now = useRef({ lines, canPick, onPick });
  now.current = { lines, canPick, onPick };

  useEffect(() => {
    if (!picked || !keyboard.current) return;
    const { view, by } = keyboard.current;
    const rows = shadowOf(view)?.querySelectorAll("[data-line][data-selected-line]") ?? [];
    rows[by === 1 ? rows.length - 1 : 0]?.scrollIntoView({ block: "nearest" });
  }, [picked]);

  const options = useMemo<FileDiffOptions<number>>(() => {
    const move = (selected: SelectedLineRange | null): void => {
      keyboard.current = null;
      const range = selected && rangeOf(selected, now.current.lines);
      if (range && now.current.canPick(range)) show(range);
    };
    return {
      enableLineSelection: true,
      enableGutterUtility: true,
      controlledSelection: true,
      // `onLineSelectionEnd` hears the `+` as well; this only makes it act.
      onGutterUtilityClick: () => undefined,
      onLineSelectionStart: move,
      onLineSelectionChange: move,
      onLineSelectionEnd: () => {
        const range = latest.current;
        show(null);
        if (range) now.current.onPick(range);
      },
      onLineEnter: ({ lineElement, lineNumber, annotationSide }) => {
        const range = rangeOf(
          { start: lineNumber, end: lineNumber, side: annotationSide },
          now.current.lines,
        );
        const root = lineElement.getRootNode();
        if (root instanceof ShadowRoot)
          root.host.toggleAttribute("data-closed", !range || !now.current.canPick(range));
      },
    };
  }, [show]);

  const moveWith = (event: KeyboardEvent<HTMLElement>, by: 1 | -1): void => {
    const view = event.currentTarget;
    // After a click in the text, the arrows are there to scroll.
    if (!picked && !view.matches(":focus-visible")) return;
    event.preventDefault();
    const from = picked ?? firstOnScreen(view, lines, stickyTop);
    const startsHere = !picked && from && canPick(from);
    const next = startsHere
      ? from
      : step(lines, from, by, picked !== null && event.shiftKey, canPick);
    keyboard.current = { view, by };
    if (next) show(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey)
      return;
    if (event.key === "ArrowDown") moveWith(event, 1);
    else if (event.key === "ArrowUp") moveWith(event, -1);
    else if (!picked) return;
    else if (event.key === "Escape") {
      event.stopPropagation();
      show(null);
    } else if (event.key === "c" || event.key === "Enter") {
      event.preventDefault();
      show(null);
      onPick(picked);
    }
  };
  return { picked, byKeyboard: keyboard.current !== null, options, onKeyDown };
}

export const selectionOf = ({ side, from, to }: DiffRange): SelectedLineRange => ({
  start: from,
  end: to,
  side: side === "old" ? "deletions" : "additions",
});

/** An unchanged line has a number on both sides: it is picked where it is now, when it can be. */
function rangeOf(selected: SelectedLineRange, lines: DiffLine[]): DiffRange | null {
  const at = (number: number, side: SelectedLineRange["side"]): DiffLine | undefined =>
    lines.find((line) => numberOn(line, side === "deletions" ? "old" : "new") === number);
  const start = at(selected.start, selected.side);
  const end = at(selected.end, selected.endSide ?? selected.side);
  if (!start || !end) return null;
  for (const side of ["new", "old"] as const) {
    const [a, b] = [numberOn(start, side), numberOn(end, side)];
    if (a !== null && b !== null) return { side, from: Math.min(a, b), to: Math.max(a, b) };
  }
  return null;
}

const shadowOf = (view: Element): ShadowRoot | null | undefined =>
  view.querySelector("diffs-container")?.shadowRoot;

/** Where a reader who starts picking is looking; `null` for the start of the file. */
function firstOnScreen(view: Element, lines: DiffLine[], stickyTop: number): DiffRange | null {
  const top = scrollerOf(view)?.getBoundingClientRect().top ?? 0;
  if (view.getBoundingClientRect().top >= top) return null;
  const numbers = shadowOf(view)?.querySelectorAll<HTMLElement>("[data-column-number]") ?? [];
  const row = [...numbers].find((number) => number.getBoundingClientRect().top >= top + stickyTop);
  if (!row) return null;
  const line = Number(row.dataset.columnNumber);
  const old = row.dataset.lineType === "change-deletion" || row.closest("[data-deletions]");
  return rangeOf({ start: line, end: line, side: old ? "deletions" : "additions" }, lines);
}

function scrollerOf(view: Element): Element | null {
  for (let element = view.parentElement; element; element = element.parentElement)
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) return element;
  return null;
}

function step(
  lines: DiffLine[],
  picked: DiffRange | null,
  by: 1 | -1,
  extend: boolean,
  canPick: CanPick,
): DiffRange | null {
  const current = picked
    ? lines.findIndex(
        (line) => numberOn(line, picked.side) === (by === 1 ? picked.to : picked.from),
      )
    : by === 1
      ? -1
      : lines.length;
  for (let index = current + by; index >= 0 && index < lines.length; index += by) {
    const line = lines[index];
    if (!line) return null;
    if (picked && extend) {
      const number = numberOn(line, picked.side);
      if (number === null) continue;
      const more = by === 1 ? { ...picked, to: number } : { ...picked, from: number };
      return canPick(more) ? more : null;
    }
    const side = sideOf(line);
    const number = numberOn(line, side);
    if (number === null) continue;
    const one = { side, from: number, to: number };
    if (canPick(one)) return one;
  }
  return null;
}
