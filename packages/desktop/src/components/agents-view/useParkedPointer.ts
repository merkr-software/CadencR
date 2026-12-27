import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { pressedControl } from "./composer-press";

/** Past this, the pointer goes somewhere: it no longer rests where it clicked. */
const MOVED_PX = 4;

/**
 * Opening a folded composer brings its buttons under the pointer that clicked
 * it. Until that pointer moves, they take no click and no hover: neither the
 * second half of a double click nor a tooltip is meant for them. Typing ends it
 * too: a later click there is on purpose. A finger has no hover, and lands where
 * it aims. The mark goes straight on the pane's element (`agents-view.css`),
 * without a render.
 */
export function useParkedPointer(
  paneRef: RefObject<HTMLElement | null>,
): (event: ReactPointerEvent<HTMLElement>) => void {
  const releaseRef = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseRef.current?.(), []);
  return (event) => {
    const pane = paneRef.current;
    const { target, clientX, clientY, pointerType } = event;
    const card = target instanceof Element ? target.closest("[data-composer-card]") : null;
    if (pointerType === "touch" || pressedControl(target)) return;
    if (!pane || !card || releaseRef.current || card.contains(document.activeElement)) return;
    const onMove = (move: PointerEvent): void => {
      if (Math.hypot(move.clientX - clientX, move.clientY - clientY) > MOVED_PX) release();
    };
    const release = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("keydown", release, true);
      delete pane.dataset.pointerParked;
      releaseRef.current = null;
    };
    releaseRef.current = release;
    pane.dataset.pointerParked = "";
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("keydown", release, true);
  };
}
