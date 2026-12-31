import { toast } from "@/lib/toast";
import { translateUi } from "@/lib/i18n/ui";

const TOAST_ID = "agents-view-screen";

/** Say what just changed on the page, with the way back. */
export function toastWithUndo(message: string, undo: () => void): void {
  toast(message, {
    id: TOAST_ID,
    action: { label: translateUi("agents.view.toast.undo", "Undo"), onClick: undo },
  });
}

/** `comesBack`: the grid follows it. */
export function toastRemoved(comesBack: boolean, undo: () => void): void {
  toastWithUndo(
    comesBack
      ? translateUi(
          "agents.view.toast.removed",
          "Taken off the screen. It comes back when it needs you.",
        )
      : translateUi(
          "agents.view.toast.removedForGood",
          "Taken off this grid. The agent itself goes on.",
        ),
    undo,
  );
}

export function toastDeleted(name: string, undo: () => void): void {
  toastWithUndo(
    translateUi("agents.view.toast.gridDeleted", "“{{name}}” deleted. Its agents go on.", { name }),
    undo,
  );
}

export function toastNobodyWaits(): void {
  toast.info(translateUi("agents.view.toast.nobodyWaits", "No agent is waiting for you."), {
    id: `${TOAST_ID}-nobody`,
  });
}

/** The lists are being read again, and nothing else changes: say when it is done. */
export function toastRefresh(reading: Promise<void>, failure: (error: unknown) => string): void {
  toast.promise(reading, {
    // Its own id: under the page's, it would take the last toast's "Undo" away.
    id: `${TOAST_ID}-refresh`,
    loading: translateUi("agents.view.toast.refreshing", "Updating the agents…"),
    success: translateUi("agents.view.toast.upToDate", "The grid is up to date."),
    error: failure,
  });
}
