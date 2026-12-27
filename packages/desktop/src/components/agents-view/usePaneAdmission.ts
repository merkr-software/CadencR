import { useCallback, useEffect, useRef, useState } from "react";
import { scheduleIdle } from "@/lib/schedule-idle";
import { intArraysEqual } from "@/lib/utils";

/** The longest a pane out of view waits for the browser to have a free moment. */
const IDLE_TIMEOUT_MS = 500;

export interface PaneWishes {
  /** In view: next, one a frame. */
  inView: readonly number[];
  /** Close to it: when the browser is free. */
  around: readonly number[];
  /** The panes that may keep the conversation they have. */
  keep: ReadonlySet<number>;
}

interface PaneAdmission {
  /** The panes that hold their conversation. */
  held: readonly number[];
  want: (wishes: PaneWishes) => void;
}

/**
 * Which panes hold a conversation. One is heavy to mount, so they come one at a
 * time, each in an update of its own: several together freeze the page, and in a
 * transition the agents that stream would restart the work over and over.
 */
export function usePaneAdmission(): PaneAdmission {
  const [held, setHeld] = useState<readonly number[]>([]);
  const heldRef = useRef(held);
  const queue = useRef<{ inView: number[]; around: number[] }>({ inView: [], around: [] });
  const pending = useRef<{ isIdle: boolean; cancel: () => void } | null>(null);
  useEffect(
    () => () => {
      pending.current?.cancel();
      pending.current = null;
    },
    [],
  );

  const hold = useCallback((ids: readonly number[]): void => {
    if (intArraysEqual(heldRef.current, ids)) return;
    heldRef.current = ids;
    setHeld(ids);
  }, []);

  const pump = useCallback((): void => {
    const { inView, around } = queue.current;
    const isIdle = inView.length === 0;
    if (isIdle && around.length === 0) return;
    if (pending.current) {
      // A pane that came into view doesn't wait for a free moment.
      if (isIdle || !pending.current.isIdle) return;
      pending.current.cancel();
    }
    const admit = (): void => {
      pending.current = null;
      const next = queue.current.inView.shift() ?? queue.current.around.shift();
      if (next !== undefined) hold([...heldRef.current, next]);
      pump();
    };
    pending.current = {
      isIdle,
      cancel: isIdle ? scheduleIdle(admit, { timeout: IDLE_TIMEOUT_MS }) : onNextFrame(admit),
    };
  }, [hold]);

  const want = useCallback(
    ({ inView, around, keep }: PaneWishes): void => {
      hold(heldRef.current.filter((id) => keep.has(id)));
      const isMissing = (id: number): boolean => !heldRef.current.includes(id);
      queue.current = { inView: inView.filter(isMissing), around: around.filter(isMissing) };
      pump();
    },
    [hold, pump],
  );
  return { held, want };
}

function onNextFrame(callback: () => void): () => void {
  const frame = requestAnimationFrame(callback);
  return () => cancelAnimationFrame(frame);
}
