import { memo, type ReactElement } from "react";
import type { ToastRecord } from "@/lib/toast/types";
import { ToastActionButton, ToastClose, ToastIcon, ToastTitle } from "./ToastParts";
import { ToastScopeLine } from "./ToastScopeLine";
import { useToastSwipe, type SwipeDirection } from "./useToastSwipe";

/**
 * One toast in full: what happened, where, the detail, what to do about it.
 * The same four lines in the same order for every toast, each left out when
 * there is nothing to say.
 */
export const ToastCard = memo(function ToastCard({
  toast,
  swipe,
}: {
  toast: ToastRecord;
  swipe: readonly SwipeDirection[];
}): ReactElement {
  const { tone, scope, description, action, cancel, leaving } = toast;
  const swiping = useToastSwipe(toast, swipe);
  const hasDetail = description !== undefined && description !== null;
  // Nothing under the title: a single button fits beside it.
  const inlineAction = action && !cancel && !scope && !hasDetail;

  return (
    <li className="toast-slot" data-leaving={leaving || undefined} inert={leaving}>
      <div className="toast-room">
        <div data-toast data-tone={tone} className="toast-card" {...swiping}>
          <ToastIcon tone={tone} />
          <div className="toast-body">
            <div className="toast-headline">
              <ToastTitle toast={toast} />
              {inlineAction && <ToastActionButton toast={toast} action={action} primary />}
            </div>
            {scope && <ToastScopeLine scope={scope} />}
            {hasDetail && <div className="toast-detail">{description}</div>}
            {!inlineAction && (action || cancel) && (
              <div className="toast-actions">
                {action && <ToastActionButton toast={toast} action={action} primary />}
                {cancel && <ToastActionButton toast={toast} action={cancel} />}
              </div>
            )}
          </div>
          <ToastClose toast={toast} />
        </div>
      </div>
    </li>
  );
});
