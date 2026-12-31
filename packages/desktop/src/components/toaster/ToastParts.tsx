import type { MouseEvent, ReactElement } from "react";
import {
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  TriangleAlert,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { closeToast, dismissToast, liveToasts } from "@/lib/toast/store";
import type { ToastAction, ToastRecord, ToastTone } from "@/lib/toast/types";

const TONE_ICONS: Record<ToastTone, LucideIcon> = {
  neutral: Info,
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  loading: LoaderCircle,
};

export function ToastIcon({ tone }: { tone: ToastTone }): ReactElement {
  const Icon = TONE_ICONS[tone];
  return (
    <Icon aria-hidden className={tone === "loading" ? "toast-icon animate-spin" : "toast-icon"} />
  );
}

/** The title, and how many times it was said. */
export function ToastTitle({ toast }: { toast: ToastRecord }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="toast-title">
      {toast.title}
      {/* A space, not a margin: on a line of its own the count starts where the title does. */}
      {toast.count > 1 && " "}
      {toast.count > 1 && (
        <span
          // Its own element for each count, so the pop plays again.
          key={toast.count}
          className="toast-count"
          role="img"
          aria-label={t("system.toasts.repeated", "{{count, number}} times", {
            count: toast.count,
            defaultValue_one: "{{count, number}} time",
          })}
        >
          ×{toast.count}
        </span>
      )}
    </span>
  );
}

/** Every toast has one, whatever its tone: closing never stops the work it reports. */
export function ToastClose({ toast }: { toast: ToastRecord }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className="toast-close hit-area"
      aria-label={t("system.toasts.close", "Close toast")}
      title={
        toast.tone === "loading"
          ? t("system.toasts.hideWork", "Hide (the work goes on)")
          : t("common.close", "Close")
      }
      onClick={() => closeToast(toast.id)}
    >
      <XIcon aria-hidden className="size-3.5" />
    </Button>
  );
}

export function ToastActionButton({
  toast,
  action,
  primary = false,
}: {
  toast: ToastRecord;
  action: ToastAction;
  primary?: boolean;
}): ReactElement {
  const run = (event: MouseEvent<HTMLButtonElement>): void => {
    action.onClick(event);
    // The handler may have turned this toast into its next stage: leave it.
    const current = liveToasts().find(({ id }) => id === toast.id);
    if (!event.defaultPrevented && current?.revision === toast.revision) dismissToast(toast.id);
  };
  return (
    <Button
      variant={primary ? "raised" : "ghost"}
      size="xs"
      className="toast-action phone:hit-area"
      onClick={run}
    >
      {action.label}
    </Button>
  );
}
