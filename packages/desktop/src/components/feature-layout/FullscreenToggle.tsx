import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactNode } from "react";
import { Maximize2Icon, Minimize2Icon } from "lucide-react";

import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { trackFeature } from "@/lib/feature-usage";
import { cn } from "@/lib/utils";
import { useLayoutFullscreenStore } from "@/stores/feature-layout-store";

/**
 * Enters or leaves fullscreen mode (see `feature-layout-store`), beside the
 * auto layout toggle. While the mode is on it is the strip's way back, so it
 * wears the pressed look of an active mode.
 */
export const FullscreenToggle = memo(function FullscreenToggle({
  active,
}: {
  active: boolean;
}): ReactNode {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("layout-fullscreen");
  const toggle = useLayoutFullscreenStore((s) => s.toggle);
  const label = active
    ? t("workspace.tools.fullscreenToggle.exit", "Exit fullscreen")
    : t(
        "workspace.tools.fullscreenToggle.enter",
        "Fullscreen: hide the sidebar and show only this tab",
      );
  return (
    <ShortcutTooltip label={label} keys={keys} alignRight>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t("workspace.tools.fullscreenToggle.fullscreen", "Fullscreen")}
        aria-pressed={active}
        data-state={active ? "on" : "off"}
        onClick={() => {
          trackFeature("pane_fullscreen");
          toggle();
        }}
        className={cn(
          "size-7",
          active && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
        )}
      >
        {active ? <Minimize2Icon className="size-4" /> : <Maximize2Icon className="size-4" />}
      </Button>
    </ShortcutTooltip>
  );
});
