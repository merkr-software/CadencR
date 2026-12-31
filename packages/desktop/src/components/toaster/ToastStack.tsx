import { useRef, useState, type ReactElement } from "react";
import type { ToastId, ToastRecord } from "@/lib/toast/types";
import { useToastAnchorStore } from "@/stores/toast-anchor-store";
import { ToastCard } from "./ToastCard";
import { ToastStackBar } from "./ToastStackBar";
import { ToastTimers } from "./ToastTimers";
import { useStackEngaged } from "./useStackEngaged";
import type { SwipeDirection } from "./useToastSwipe";

const MAX_SHOWN = 3;
const SWIPE: readonly SwipeDirection[] = ["left"];
const NONE: ReadonlySet<ToastId> = new Set();

/** The latest ones, after those of `staying`. */
function pickShown(
  live: readonly ToastRecord[],
  staying: ReadonlySet<ToastId>,
): ReadonlySet<ToastId> {
  const kept = live.filter((toast) => staying.has(toast.id));
  const others = live.filter((toast) => !staying.has(toast.id));
  const latest = others.slice(Math.max(0, others.length - (MAX_SHOWN - kept.length)));
  return new Set([...kept, ...latest].map((toast) => toast.id));
}

/** While the user is on the stack, one more never takes the place of those it shows. */
function useShownIds(live: readonly ToastRecord[], engaged: boolean): ReadonlySet<ToastId> {
  const [last, setLast] = useState(NONE);
  const shown = pickShown(live, engaged ? last : NONE);
  if (shown.size !== last.size || [...shown].some((id) => !last.has(id))) setLast(shown);
  return shown;
}

/**
 * The desktop layout's toasts. The oldest stays where it came, next to the
 * anchor, and each new one goes past the last: a toast never moves under the
 * pointer because another one arrived.
 */
export function ToastStack({
  toasts,
  sticky,
}: {
  toasts: readonly ToastRecord[];
  sticky: boolean;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const anchor = useToastAnchorStore((state) => state.anchor);
  const [showAll, setShowAll] = useState(false);
  const { engaged, engagement, stay } = useStackEngaged(root);
  const live = toasts.filter((toast) => !toast.leaving);
  const picked = useShownIds(live, engaged);
  const shownIds = showAll ? new Set(live.map((toast) => toast.id)) : picked;

  return (
    <div
      ref={root}
      className="toast-stack"
      data-placement={anchor ? "sidebar" : "top"}
      style={anchor ?? undefined}
      {...engagement}
    >
      <ol className="toast-list">
        {toasts
          .filter((toast) => toast.leaving || shownIds.has(toast.id))
          .map((toast) => (
            <ToastCard key={toast.id} toast={toast} swipe={SWIPE} />
          ))}
      </ol>
      {live.length > 1 && (
        <ToastStackBar
          sticky={sticky}
          hidden={live.length - shownIds.size}
          onShowAll={() => {
            stay();
            setShowAll(true);
          }}
        />
      )}
      {!sticky && <ToastTimers toasts={live} shownIds={shownIds} paused={engaged} />}
    </div>
  );
}
