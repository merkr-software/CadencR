import { memo, type ReactElement, type ReactNode } from "react";
import {
  ArchiveIcon,
  Columns3Icon,
  LayoutGridIcon,
  LayoutPanelLeftIcon,
  type LucideIcon,
} from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { SidebarCollapsedChrome } from "@/components/SidebarCollapsedChrome";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { UnifiedAgentsPerRowStepper } from "@/components/UnifiedAgentsPerRowStepper";
import type { UnifiedAgentsPerRowSetting } from "@/components/UnifiedAgentsPerRowSetting";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { AGENTS_SCOPES, type AgentsScope } from "@/lib/agents-view/agents-filter";
import { AGENTS_LAYOUTS, type AgentsLayout } from "@/lib/agents-view/pane-geometry";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { cn } from "@/lib/utils";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import type { AgentsScreen } from "./useAgentsScreen";

interface AgentsBarProps {
  screen: AgentsScreen;
  /** The strip in miniature, the "+" menu and the find field. */
  map: ReactNode;
  addMenu: ReactNode;
  finder: ReactNode;
  perRow: UnifiedAgentsPerRowSetting;
  onTidy: () => void;
}

/** One line: who is shown, where they are, who to add or find, how they are laid out. */
export function AgentsBar({
  screen,
  map,
  addMenu,
  finder,
  perRow,
  onTidy,
}: AgentsBarProps): ReactElement {
  const { t } = useUiTranslation();
  const { collapsed, setCollapsed } = useSidebarCollapsed();
  const layout = useAgentsViewStore((state) => state.layout);
  return (
    <header
      data-feature-header
      data-agents-header
      data-window-control-safe
      className={cn(
        "titlebar-drag flex shrink-0 items-center gap-3 border-b border-border/40 bg-background px-3 desktop:px-6",
        HAS_MAC_WINDOW_CONTROLS ? "h-18" : "h-16",
      )}
    >
      <SidebarCollapsedChrome visible={collapsed} onExpand={() => setCollapsed(false)} />
      <h1 className="sr-only">{t("agents.view.title", "Agents")}</h1>
      <Scopes counts={screen.counts} />
      {map}
      {addMenu}
      {finder}
      <TidyButton count={screen.tidyable.length} isFiltered={screen.isFiltered} onTidy={onTidy} />
      <Layouts layout={layout} />
      {layout !== "lead" && (
        <div data-agents-per-row className="shrink-0">
          <UnifiedAgentsPerRowStepper
            value={perRow.value}
            isLoading={perRow.isLoading}
            isSaving={perRow.isSaving}
            onChange={perRow.setValue}
          />
        </div>
      )}
    </header>
  );
}

const Scopes = memo(function Scopes({ counts }: { counts: AgentsScreen["counts"] }): ReactElement {
  const { t } = useUiTranslation();
  const scope = useAgentsViewStore((state) => state.scope);
  const hasChips = useAgentsViewStore((state) => state.chips.length > 0);
  return (
    <ToggleGroup
      type="single"
      value={scope}
      // Clicking the one in use goes back to everyone.
      onValueChange={(next) =>
        useAgentsViewStore
          .getState()
          .setFilter({ scope: AGENTS_SCOPES.find((candidate) => candidate === next) ?? "active" })
      }
      aria-label={t("agents.view.scope.label", "Which agents to show")}
      className="titlebar-no-drag shrink-0 flex-nowrap rounded-lg"
    >
      {AGENTS_SCOPES.map((value) => (
        <ToggleGroupItem key={value} value={value} className="h-6.5 gap-1.5 px-2.5">
          {scopeLabel(value, hasChips, t)}
          <span
            className={cn(
              "text-[11px] tabular-nums opacity-70",
              value === "forMe" &&
                counts.forMe > 0 &&
                "font-semibold text-(--acc-yellow) opacity-100",
            )}
          >
            {counts[value]}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
});

function scopeLabel(scope: AgentsScope, hasChips: boolean, t: UiTranslator): string {
  if (scope === "forMe") return t("agents.view.scope.forMe", "For me");
  if (scope === "working") return t("agents.view.scope.working", "Working");
  // A filter looks among every conversation, those at rest included.
  return hasChips ? t("agents.view.scope.all", "All") : t("agents.view.scope.active", "Active");
}

const TidyButton = memo(function TidyButton({
  count,
  isFiltered,
  onTidy,
}: {
  count: number;
  isFiltered: boolean;
  onTidy: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-tidy");
  if (count === 0) return null;
  return (
    <ShortcutTooltip
      label={
        isFiltered
          ? t("agents.view.tidy.filteredHint", "Take off what no longer matches the filter")
          : t("agents.view.tidy.hint", "Take off what is finished and read")
      }
      keys={keys}
      alignRight
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onTidy}
        aria-label={`${t("agents.view.tidy.action", "Tidy up")} (${count})`}
        className="titlebar-no-drag h-8 gap-1.5 rounded-lg px-2.5 text-xs"
      >
        <ArchiveIcon className="size-3.5" />
        <span data-agents-tidy-label>{t("agents.view.tidy.action", "Tidy up")}</span>
        <span className="tabular-nums opacity-70">{count}</span>
      </Button>
    </ShortcutTooltip>
  );
});

const LAYOUT_ICON: Record<AgentsLayout, LucideIcon> = {
  grid: LayoutGridIcon,
  columns: Columns3Icon,
  lead: LayoutPanelLeftIcon,
};

const Layouts = memo(function Layouts({ layout }: { layout: AgentsLayout }): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-layout");
  return (
    <ToggleGroup
      type="single"
      value={layout}
      onValueChange={(next) => {
        const picked = AGENTS_LAYOUTS.find((candidate) => candidate === next);
        if (picked) useAgentsViewStore.getState().setLayout(picked);
      }}
      aria-label={t("agents.view.layout.label", "Layout")}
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
  );
});

function layoutLabel(layout: AgentsLayout, t: UiTranslator): string {
  if (layout === "grid") return t("agents.view.layout.grid", "Grid");
  if (layout === "columns") return t("agents.view.layout.columns", "Columns");
  return t("agents.view.layout.lead", "One large, the others beside it");
}
