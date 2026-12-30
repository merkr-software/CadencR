import { memo, type CSSProperties } from "react";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useToastAnchorStore, type ToastAnchor } from "@/stores/toast-anchor-store";

// Toasts stack in the sidebar, above its footer (why: DESIGN.md "Toasts");
// without an expanded sidebar they fall back to top-center, and on a phone
// under the page's 44px header, whose buttons they must leave in reach.
const FALLBACK_WIDTH = 380;
const FALLBACK_TOP = "calc(env(safe-area-inset-top) + 16px)";
const PHONE_FALLBACK_TOP = "calc(env(safe-area-inset-top) + 52px)";

function placement(
  anchor: ToastAnchor | null,
  phone: boolean,
): Pick<ToasterProps, "position" | "offset" | "mobileOffset" | "swipeDirections"> {
  if (anchor === null) {
    // In an iOS standalone PWA the UI runs under the status bar
    // (black-translucent + viewport-fit=cover); the inset is 0 elsewhere.
    const offset = { top: phone ? PHONE_FALLBACK_TOP : FALLBACK_TOP };
    // Below 600px Sonner reads `mobileOffset` and spans the toasts full-width.
    return { position: "top-center", offset, mobileOffset: offset };
  }
  const offset = { bottom: anchor.bottom, left: anchor.left };
  return {
    position: "bottom-left",
    offset,
    // Sonner's narrow layout sizes a toast from its left offset alone.
    mobileOffset: { ...offset, right: anchor.left },
    // Not down, Sonner's other default here: the drag would cover the footer.
    swipeDirections: ["left"],
  };
}

const TOAST_ICONS: ToasterProps["icons"] = {
  success: <CircleCheck />,
  error: <CircleAlert />,
  warning: <TriangleAlert />,
  info: <Info />,
  loading: <LoaderCircle className="animate-spin" />,
  close: <X />,
};

/**
 * Themed Sonner wrapper. Every variant shares the `--popover` surface; the
 * variant is carried by a tinted icon well (and a tinted rim for errors and
 * warnings). All chrome lives in `toast.css`. Per-call styling overrides at
 * the call site are forbidden — extend the styles there instead.
 *
 * Memoized: it renders when the anchor or its accessible labels change, never
 * because the surrounding overlays did.
 */
const Toaster = memo(function Toaster({ toastOptions, ...props }: ToasterProps) {
  const { t } = useUiTranslation();
  const anchor = useToastAnchorStore((s) => s.anchor);
  const phone = useIsMobile();
  return (
    <Sonner
      {...placement(anchor, phone)}
      // Every locale reads left to right; without it Sonner asks the document's
      // computed style on each render.
      dir="ltr"
      containerAriaLabel={t("system.toasts.notifications", "Notifications")}
      closeButton
      gap={8}
      icons={TOAST_ICONS}
      toastOptions={{
        closeButtonAriaLabel: t("system.toasts.close", "Close toast"),
        ...toastOptions,
      }}
      style={
        {
          "--width": `${anchor?.width ?? FALLBACK_WIDTH}px`,
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as CSSProperties
      }
      {...props}
    />
  );
});

export { Toaster };
