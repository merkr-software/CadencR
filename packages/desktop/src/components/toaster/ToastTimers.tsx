import type { ReactElement } from "react";
import { useDocumentVisible } from "@/hooks/useDocumentVisible";
import { isHeldToast } from "@/lib/toast/lifetime";
import type { ToastId, ToastRecord } from "@/lib/toast/types";
import { useToastTimer } from "./useToastTimer";

/**
 * The clocks of every toast, drawn or not: one waiting behind the others that
 * asks for nothing leaves in its own time, never to be shown late.
 */
export function ToastTimers({
  toasts,
  shownIds,
  paused,
}: {
  toasts: readonly ToastRecord[];
  shownIds: ReadonlySet<ToastId>;
  paused: boolean;
}): ReactElement {
  const visible = useDocumentVisible();
  return (
    <>
      {toasts.map((toast) => (
        <ToastTimer
          key={toast.id}
          toast={toast}
          paused={paused || (isHeldToast(toast) && !(visible && shownIds.has(toast.id)))}
        />
      ))}
    </>
  );
}

function ToastTimer({ toast, paused }: { toast: ToastRecord; paused: boolean }): null {
  useToastTimer(toast, paused);
  return null;
}
