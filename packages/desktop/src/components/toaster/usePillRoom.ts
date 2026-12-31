import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import { shallow } from "zustand/shallow";

/** What a finger may be aiming at in a page header. */
const CONTROL =
  "a,button,input,select,textarea,[role=button],[role=tab],[role=menuitem],[role=switch],[contenteditable=true]";
/** Between two looks at the page: a page or a dialog can open under a pill. */
const LOOK_EVERY_MS = 500;
/** Finer than the narrowest control. */
const STEP_PX = 20;
/** Kept between the pill and a control. */
const GAP_PX = 4;
/** Narrower than this many times its height, a pill says nothing: look lower. */
const ROOMY = 4;
/** Narrower than this many times its height, it can't hold a word beside its glyph and its ✕. */
const TIGHTEST = 2.5;
/** How far down it may go, in the same measure: under a header, not halfway down the page. */
const LOWEST = 4;

interface Room {
  left: number;
  right: number;
  top: number;
}

const widthOf = (room: Room): number => room.right - room.left;

/** The control under the toaster at this point, if there is one. */
function controlAt(x: number, y: number, toaster: Element): DOMRect | null {
  const under = document.elementsFromPoint(x, y).find((element) => !toaster.contains(element));
  return under?.closest(CONTROL)?.getBoundingClientRect() ?? null;
}

/** The widest part of `strip` with no control in it, and where its controls end. */
function scan(strip: DOMRect, toaster: Element): { room: Room; below: number } {
  // Its bottom too: a taller header holds its controls lower down.
  const rows = [(strip.top + strip.bottom) / 2, strip.bottom - 1];
  let room: Room = { left: strip.left, right: strip.left, top: strip.top };
  let below = strip.bottom;
  let left = strip.left;
  const close = (right: number): void => {
    if (right - left > widthOf(room)) room = { left, right, top: strip.top };
  };
  for (let x = strip.left; x < strip.right;) {
    const controls = rows.flatMap((y) => controlAt(x, y, toaster) ?? []);
    if (controls.length > 0) {
      close(Math.min(...controls.map((control) => control.left)) - GAP_PX);
      left = Math.max(...controls.map((control) => control.right)) + GAP_PX;
      below = Math.max(below, ...controls.map((control) => control.bottom + GAP_PX));
    }
    x = Math.max(x + STEP_PX, left);
  }
  close(strip.right);
  return { room, below };
}

/**
 * In `strip` when it has the room, else under what fills it: a search field, say.
 * With controls everywhere, over them: a toast no one can read or close is worse.
 */
function findRoom(strip: DOMRect, toaster: Element): Room {
  let { room, below } = scan(strip, toaster);
  while (widthOf(room) < ROOMY * strip.height && below < strip.top + LOWEST * strip.height) {
    const lower = scan(new DOMRect(strip.left, below, strip.width, strip.height), toaster);
    if (widthOf(lower.room) > widthOf(room)) room = lower.room;
    below = lower.below;
  }
  if (widthOf(room) >= TIGHTEST * strip.height) return room;
  return { left: strip.left, right: strip.right, top: strip.top };
}

/**
 * Where the phone's pill fits between the controls of the page header, as the
 * style of the strip it sits in: headers differ (Back, "…", a viewer's row of
 * actions, a plugin's page), and a toast must never take the place of a button.
 */
export function usePillRoom(
  strip: RefObject<HTMLElement | null>,
  enabled: boolean,
): CSSProperties | undefined {
  const [margins, setMargins] = useState<Room | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const look = (): void => {
      const element = strip.current;
      if (!element || document.hidden) return;
      const box = element.getBoundingClientRect();
      const room = findRoom(box, element);
      const next = {
        left: Math.round(room.left - box.left),
        right: Math.round(box.right - room.right),
        top: Math.round(room.top - box.top),
      };
      setMargins((last) => (shallow(last, next) ? last : next));
    };
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [strip, enabled]);
  if (!enabled || !margins) return undefined;
  return {
    paddingLeft: margins.left,
    paddingRight: margins.right,
    gridTemplateRows: `${margins.top}px auto`,
  };
}
