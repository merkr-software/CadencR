import { lazy, Suspense, type ReactElement } from "react";
import { Loader2 } from "lucide-react";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useRemoteDialogStore } from "@/stores/remote-dialog-store";

// The dialog (and its QR dependency) only loads when the user opens the panel.
const RemoteAccessDialog = lazy(() =>
  import("./RemoteAccessDialog").then((m) => ({ default: m.RemoteAccessDialog })),
);

/**
 * The host's Remote access dialog, mounted once at the root so the sidebar
 * button, the "device connected" toast and Settings › Machines all open the
 * same dialog, whether or not the sidebar is expanded. Managing remote access
 * is host-only, so a remote browser never renders it.
 */
export function RemoteAccessDialogHost(): ReactElement | null {
  const { t } = useUiTranslation();
  const open = useRemoteDialogStore((s) => s.open);
  const setOpen = useRemoteDialogStore((s) => s.setOpen);
  if (!open || isBrowserRemote()) return null;
  return (
    <Suspense
      fallback={
        // Brief dialog-chunk load: a dimmed backdrop + spinner so the open
        // click has immediate, modal-shaped feedback instead of a dead frame.
        <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-black/40">
          <Loader2 className="size-5 animate-spin text-white" aria-hidden />
          <span className="sr-only">{t("remote.host.opening", "Opening remote access…")}</span>
        </div>
      }
    >
      <RemoteAccessDialog onOpenChange={setOpen} />
    </Suspense>
  );
}
