import { useEffect, useRef, useState, type ReactElement } from "react";
import { isTranslatedText } from "@/lib/i18n/toast-text";
import { useUiTranslation } from "@/lib/i18n/ui";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import type { ToastRecord } from "@/lib/toast/types";
import { ToastCard } from "./ToastCard";
import { ToastActionButton, ToastClose, ToastIcon, ToastTitle } from "./ToastParts";
import { ToastScopeLine } from "./ToastScopeLine";
import { ToastStackBar } from "./ToastStackBar";
import { ToastTimers } from "./ToastTimers";
import { useStackEngaged } from "./useStackEngaged";
import { usePillRoom } from "./usePillRoom";
import { useToastSwipe, type SwipeDirection } from "./useToastSwipe";

const PILL_SWIPE: readonly SwipeDirection[] = ["up", "left", "right"];
const CARD_SWIPE: readonly SwipeDirection[] = ["left", "right"];

/**
 * From the back to the front: work in progress stays behind what has happened,
 * and its outcome comes forward, whenever it started. Two works keep the order
 * they came in: each step of one would otherwise take the pill from the other.
 */
function byPlace(a: ToastRecord, b: ToastRecord): number {
  const [aWorks, bWorks] = [a, b].map((toast) => toast.tone === "loading");
  if (aWorks !== bWorks) return aWorks ? -1 : 1;
  return aWorks ? 0 : a.revision - b.revision;
}

/**
 * The phone layout's toasts: one pill in the page header, over its title and
 * between its buttons, never on one (`usePillRoom`). A tap on it opens every
 * toast in full; a tap elsewhere folds them back.
 */
export function PhoneToasts({
  toasts,
  sticky,
}: {
  toasts: readonly ToastRecord[];
  sticky: boolean;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const { engaged, engagement, stay } = useStackEngaged(root);
  const ordered = toasts.toSorted(byPlace);
  const live = ordered.filter((toast) => !toast.leaving);
  const front = live.at(-1);
  const pillRoom = usePillRoom(root, !open);

  useEffect(() => {
    if (!open) return;
    // A press on a toast, or on a menu one of them opened, never gets here
    // (`useStackEngaged`).
    const fold = (): void => setOpen(false);
    const foldOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      // This Escape is for the toasts, not for the page or the agent under them
      // (`toastsOwnKeyEvent` tells the listeners that come before this one).
      event.stopImmediatePropagation();
      fold();
    };
    document.addEventListener("pointerdown", fold);
    window.addEventListener("keydown", foldOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", fold);
      window.removeEventListener("keydown", foldOnEscape, true);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="phone-toasts"
      data-open={open || undefined}
      data-window-buttons={HAS_MAC_WINDOW_CONTROLS || undefined}
      style={pillRoom}
      {...engagement}
    >
      {open ? (
        <>
          <ol className="toast-list">
            {ordered.toReversed().map((toast) => (
              <ToastCard key={toast.id} toast={toast} swipe={CARD_SWIPE} />
            ))}
          </ol>
          {live.length > 1 && <ToastStackBar sticky={sticky} />}
        </>
      ) : (
        ordered
          .filter((toast) => toast.leaving || toast === front)
          .map((toast) => (
            <PhoneToastPill
              key={toast.id}
              toast={toast}
              waiting={live.length - 1}
              onOpen={() => {
                stay();
                setOpen(true);
              }}
            />
          ))
      )}
      {!sticky && (
        <ToastTimers
          toasts={live}
          shownIds={new Set(front ? [front.id] : [])}
          paused={open || engaged}
        />
      )}
    </div>
  );
}

function PhoneToastPill({
  toast,
  waiting,
  onOpen,
}: {
  toast: ToastRecord;
  waiting: number;
  onOpen: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const swiping = useToastSwipe(toast, PILL_SWIPE);
  const { tone, scope, description, action, leaving } = toast;
  // Not a list of steps or a form: the pill has room for nothing else.
  const isLine = typeof description === "string" || isTranslatedText(description);
  return (
    <div
      data-toast
      data-tone={tone}
      data-leaving={leaving || undefined}
      inert={leaving}
      className="toast-pill"
      {...swiping}
    >
      <ToastIcon tone={tone} />
      <div className="toast-pill-content">
        <button
          type="button"
          className="toast-pill-text phone:hit-area"
          aria-expanded={false}
          title={t("system.toasts.open", "Show the whole message")}
          onClick={onOpen}
        >
          <ToastTitle toast={toast} />
          {scope ? (
            <ToastScopeLine scope={scope} />
          ) : (
            isLine && <span className="toast-detail">{description}</span>
          )}
        </button>
        {/* Wraps out of sight when the title needs the room: the open card has it. */}
        {action && <ToastActionButton toast={toast} action={action} primary />}
      </div>
      {waiting > 0 && !leaving && <span className="toast-pill-waiting">+{waiting}</span>}
      <ToastClose toast={toast} />
    </div>
  );
}
