import { useEffect, useRef, type RefObject } from "react";

type Direction = "up" | "down";

/**
 * Keeps the focus on a section's arrows as it moves, so they can be pressed
 * again: moving the list item (or disabling the button at either end) would
 * drop it to the page. Once the saved order arrives, the pressed arrow takes
 * it back, or the other one when the section reached the end.
 */
export function useArrowMoves(
  order: readonly string[],
  first: boolean,
  last: boolean,
  shift: (direction: Direction) => void,
): {
  upRef: RefObject<HTMLButtonElement | null>;
  downRef: RefObject<HTMLButtonElement | null>;
  move: (direction: Direction) => void;
} {
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const pressed = useRef<Direction | null>(null);
  useEffect(() => {
    const direction = pressed.current;
    if (!direction) return;
    pressed.current = null;
    const atEnd = direction === "up" ? first : last;
    const keepsUp = direction === "up" ? !atEnd : atEnd;
    (keepsUp ? upRef : downRef).current?.focus();
  }, [order, first, last]);
  return {
    upRef,
    downRef,
    move: (direction) => {
      pressed.current = direction;
      shift(direction);
    },
  };
}
