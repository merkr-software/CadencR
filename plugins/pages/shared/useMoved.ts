import { useEffect } from "react";

import type { TicketError } from "./ticket";

/** Runs `onMoved` when a request finds that the group is another one now. */
export function useMoved(error: TicketError | null, onMoved: () => void): void {
  const moved = error?.kind === "moved";
  useEffect(() => {
    if (moved) onMoved();
  }, [moved, onMoved]);
}
