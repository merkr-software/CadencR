import { useEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from "react";
import { getCoarsePointerSnapshot } from "@/lib/form-factor";

/** iOS starts its own text selection a little later; stay ahead of it. */
export const LONG_PRESS_MS = 450;
/** A finger drifting further than this is scrolling, not pressing. */
const MOVE_TOLERANCE_PX = 10;
/** How long after the finger lifts the press still claims a trailing click. */
const TRAILING_CLICK_MS = 400;

interface TouchLongPressHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  /** True for the click that ends a long press: the caller skips it. */
  consumeLongPressClick: () => boolean;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * A long press with a finger, for links whose own menu replaces the browser's.
 * iOS fires no `contextmenu` on a touch, so a timer detects the press; Android
 * fires one, which is cancelled so its native link menu and text selection
 * stay away. Mouse and pen input is left alone: a right-click keeps reaching
 * the surrounding menus. `onLongPress` must be stable (a state setter, a
 * `useCallback`): the handlers are built once per value.
 */
export function useTouchLongPress(onLongPress: () => void): TouchLongPressHandlers {
  const pressTimerRef = useRef<Timer | null>(null);
  const releaseTimerRef = useRef<Timer | null>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  // From the press firing until just after the finger lifts.
  const firedRef = useRef(false);

  useEffect(
    () => () => {
      if (pressTimerRef.current !== null) clearTimeout(pressTimerRef.current);
      if (releaseTimerRef.current !== null) clearTimeout(releaseTimerRef.current);
    },
    [],
  );

  return useMemo<TouchLongPressHandlers>(() => {
    const cancelPress = (): void => {
      if (pressTimerRef.current !== null) clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
      originRef.current = null;
    };
    const clearFired = (): void => {
      if (releaseTimerRef.current !== null) clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
      firedRef.current = false;
    };
    const fire = (): void => {
      cancelPress();
      firedRef.current = true;
      onLongPress();
    };
    const release = (): void => {
      cancelPress();
      if (!firedRef.current) return;
      // The click a lifted finger may still dispatch belongs to the press; a
      // later Enter or click on the link is the user's own.
      if (releaseTimerRef.current !== null) clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = setTimeout(clearFired, TRAILING_CLICK_MS);
    };
    return {
      onPointerDown: (event) => {
        if (event.pointerType !== "touch") {
          clearFired();
          return;
        }
        // A second finger is a pinch, not a press.
        if (!event.isPrimary) {
          cancelPress();
          return;
        }
        clearFired();
        cancelPress();
        // A touch screen with a fine primary pointer (a touch laptop) keeps
        // the Radix context-menu trigger around the link enabled: cancelling
        // the press stops it from opening its own menu on the same hold. On a
        // phone or tablet that trigger is disabled, and the press stays on the
        // browser's untouched path (iOS dispatches the tap's click from it).
        if (!getCoarsePointerSnapshot()) event.preventDefault();
        originRef.current = { x: event.clientX, y: event.clientY };
        pressTimerRef.current = setTimeout(fire, LONG_PRESS_MS);
      },
      onPointerMove: (event) => {
        const origin = originRef.current;
        if (!origin) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (dx * dx + dy * dy > MOVE_TOLERANCE_PX * MOVE_TOLERANCE_PX) cancelPress();
      },
      onPointerUp: release,
      onPointerCancel: release,
      onContextMenu: (event) => {
        // Android's own long press: a finger still down, or one that just fired.
        if (originRef.current === null && !firedRef.current) return;
        event.preventDefault();
        if (!firedRef.current) fire();
      },
      consumeLongPressClick: () => {
        const fired = firedRef.current;
        clearFired();
        return fired;
      },
    };
  }, [onLongPress]);
}
