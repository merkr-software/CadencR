import { translateUi as t } from "@/lib/i18n/ui";
import { useEffect } from "react";
import { toast } from "@/lib/toast";
import { z } from "zod";
import { desktopBridge } from "@/lib/desktop-bridge";
import type { WindowStateNotice } from "@/shared/window-state-notice";

const noticesSchema = z.array(
  z.object({ failure: z.enum(["read", "save"]), message: z.string() }),
) satisfies z.ZodType<WindowStateNotice[]>;

function showWindowStateNotice({ failure, message }: WindowStateNotice): void {
  if (failure === "read") {
    toast.warning(
      t("system.window.restoreFailed", "Couldn't restore the window's size and position"),
      {
        description: t(
          "system.window.restoreFailedDetail",
          "The window opened at its default size: {{message}}",
          { message },
        ),
      },
    );
    return;
  }
  toast.warning(t("system.window.saveFailed", "Couldn't save the window's size and position"), {
    description: t(
      "system.window.saveFailedDetail",
      "The next launch opens at the last place saved: {{message}}",
      { message },
    ),
  });
}

/**
 * Tells the user once when main could not restore or save the main window's
 * size and position: the app opened anyway (`electron/main/window-state.ts`).
 * Main keeps the notices from before this mounts; it drains them now, and
 * again each time main says more arrived. A drain empties main's queue, so
 * what it returns is shown even if this unmounted meanwhile (a toast outlives
 * it). No-op outside the desktop shell.
 */
export function WindowStateNotifier(): null {
  useEffect(() => {
    const drain = desktopBridge.windowStateNotices;
    const subscribe = desktopBridge.onWindowStateNotice;
    if (!drain || !subscribe) return;
    const showPending = (): void => {
      drain()
        .then((notices) => noticesSchema.parse(notices).forEach(showWindowStateNotice))
        .catch((error: unknown) =>
          toast.error(
            t("system.window.noticesFailed", "Couldn't check the window's size and position"),
            { description: error instanceof Error ? error.message : String(error) },
          ),
        );
    };
    const off = subscribe(showPending);
    showPending();
    return off;
  }, []);
  return null;
}
