import { useEffect, useRef, type RefObject } from "react";
import { getDeepestActiveElement, isEditableShortcutTarget } from "@/lib/shortcuts/dom-targets";

/**
 * Opening the page leaves the focus on what opened it, usually its sidebar
 * link, where the arrow shortcuts move through the sidebar. It goes to the
 * strip once there is one, unless the user is already elsewhere. The strip and
 * not a pane: nobody has picked one yet.
 */
export function useFocusOnOpen(
  scrollerRef: RefObject<HTMLElement | null>,
  hasStrip: boolean,
): void {
  const openedFrom = useRef<Element | null>(null);
  const isDone = useRef(false);
  useEffect(() => {
    openedFrom.current = getDeepestActiveElement();
  }, []);
  useEffect(() => {
    if (!hasStrip || isDone.current) return;
    isDone.current = true;
    const active = getDeepestActiveElement();
    if (active !== openedFrom.current || isEditableShortcutTarget(active)) return;
    scrollerRef.current?.focus({ preventScroll: true });
  }, [hasStrip, scrollerRef]);
}
