import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { useShortcutLabel } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import { closeAllToasts } from "@/lib/toast/store";

/** Past the last toast of a stack: the ones it leaves out, if it does, and closing them all. */
export function ToastStackBar({
  sticky,
  hidden = 0,
  onShowAll,
}: {
  /** On the crash screen, where no shortcut runs. */
  sticky: boolean;
  hidden?: number;
  onShowAll?: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const shortcut = useShortcutLabel("clear-toasts");
  return (
    <div className="toast-bar">
      {hidden > 0 && (
        <Button
          variant="ghost"
          size="xs"
          className="toast-bar-button phone:hit-area"
          onClick={onShowAll}
        >
          {t("system.toasts.more", "{{count, number}} more", {
            count: hidden,
            defaultValue_one: "{{count, number}} more",
          })}
        </Button>
      )}
      <Button
        variant="ghost"
        size="xs"
        className="toast-bar-button phone:hit-area"
        title={sticky ? undefined : shortcut}
        onClick={closeAllToasts}
      >
        {t("system.toasts.clearAll", "Clear all")}
      </Button>
    </div>
  );
}
