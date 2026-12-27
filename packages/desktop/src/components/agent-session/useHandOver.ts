import { useCallback, useState } from "react";
import { animationsDisabled } from "@/lib/animations/animations-disabled";

interface HandOver {
  enteringId: string;
  leavingId: string;
}

/**
 * The item scrolling into a one-line slot and the one scrolling out. Lives in
 * the row, not in the slot: a remount of the slot (the head of a tool run turns
 * from a div into a button when its second step arrives) must not lose the
 * hand-over. It ends with the animation, so a pane shown again (a parked tab
 * leaves `display: none`, which restarts CSS animations) does not replay it;
 * one cut short by hiding restarts on show and still ends.
 * A row (re)mounted by the virtualizer or a history load starts still, and so
 * does every swap when animations are off.
 */
export function useHandOver(newestId: string | undefined) {
  const [shownId, setShownId] = useState(newestId);
  const [handOver, setHandOver] = useState<HandOver | null>(null);
  if (shownId !== newestId) {
    setShownId(newestId);
    setHandOver(
      animationsDisabled() || !shownId || !newestId
        ? null
        : { enteringId: newestId, leavingId: shownId },
    );
  }
  const endHandOver = useCallback(() => setHandOver(null), []);
  return { handOver, endHandOver };
}
