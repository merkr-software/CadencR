import { memo, useState, type ReactElement } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useShortcut } from "@/hooks/useShortcut";
import { useUiTranslation } from "@/lib/i18n/ui";
import { closeAllToasts, useToastStore } from "@/lib/toast/store";
import { PhoneToasts } from "./PhoneToasts";
import { ToastStack } from "./ToastStack";

/**
 * Draws what `toast` (`lib/toast`) shows. Mounted once, outside the pages.
 *
 * `standalone` is for the crash screen, which has no provider around it: only
 * the toasts shown from then on, each until it is closed.
 */
export const Toaster = memo(function Toaster({
  standalone = false,
}: {
  standalone?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const toasts = useToastStore((state) => state.toasts);
  const [before] = useState(() =>
    standalone ? Math.max(0, ...toasts.map((toast) => toast.revision)) : 0,
  );
  const phone = useIsMobile();
  const shown = toasts.filter((toast) => toast.revision > before);
  const Layout = phone ? PhoneToasts : ToastStack;
  return (
    <section
      data-toaster
      aria-label={t("system.toasts.notifications", "Notifications")}
      // Always mounted: a live region announces what is added to it, not itself.
      aria-live="polite"
      aria-relevant="additions text"
    >
      {!standalone && shown.length > 0 && <ClearToastsShortcut />}
      {shown.length > 0 && <Layout toasts={shown} sticky={standalone} />}
    </section>
  );
});

function ClearToastsShortcut(): null {
  useShortcut("clear-toasts", closeAllToasts, { preventDefault: true });
  return null;
}
