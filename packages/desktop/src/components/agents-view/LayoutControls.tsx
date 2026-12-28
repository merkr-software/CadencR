import { memo, type ReactElement } from "react";
import { Columns3Icon, LayoutGridIcon, LayoutPanelLeftIcon, type LucideIcon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { UnifiedAgentsPerRowStepper } from "@/components/UnifiedAgentsPerRowStepper";
import type { UnifiedAgentsPerRowSetting } from "@/components/UnifiedAgentsPerRowSetting";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { AGENTS_LAYOUTS, type AgentsLayout } from "@/lib/agents-view/pane-geometry";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useCurrentGrid } from "@/stores/agents-view-store";

const LAYOUT_ICON: Record<AgentsLayout, LucideIcon> = {
  grid: LayoutGridIcon,
  columns: Columns3Icon,
  lead: LayoutPanelLeftIcon,
};

/** How the grid shown is laid out: its arrangement, and its columns when it has a choice. */
export const LayoutControls = memo(function LayoutControls({
  columns,
  onLayout,
}: {
  columns: UnifiedAgentsPerRowSetting;
  onLayout: (layout: AgentsLayout) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-layout");
  const layout = useCurrentGrid((grid) => grid.layout);
  return (
    <>
      <ToggleGroup
        {...guideAnchor("agents.layout")}
        type="single"
        value={layout}
        onValueChange={(next) => {
          const picked = AGENTS_LAYOUTS.find((candidate) => candidate === next);
          if (picked) onLayout(picked);
        }}
        aria-label={t("agents.view.layout.label", "Layout")}
        data-agents-layouts
        className="titlebar-no-drag shrink-0 flex-nowrap rounded-lg"
      >
        {AGENTS_LAYOUTS.map((value) => {
          const Icon = LAYOUT_ICON[value];
          const label = layoutLabel(value, t);
          return (
            <ShortcutTooltip key={value} label={label} keys={keys} alignRight>
              <ToggleGroupItem value={value} aria-label={label} className="h-6.5 px-2">
                <Icon className="size-3.5" />
              </ToggleGroupItem>
            </ShortcutTooltip>
          );
        })}
      </ToggleGroup>
      {layout !== "lead" && (
        <div data-agents-per-row className="shrink-0">
          <UnifiedAgentsPerRowStepper
            value={columns.value}
            isLoading={columns.isLoading}
            isSaving={columns.isSaving}
            onChange={columns.setValue}
          />
        </div>
      )}
    </>
  );
});

function layoutLabel(layout: AgentsLayout, t: UiTranslator): string {
  if (layout === "grid") return t("agents.view.layout.grid", "Grid");
  if (layout === "columns") return t("agents.view.layout.columns", "Columns");
  return t("agents.view.layout.lead", "One large, the others beside it");
}
