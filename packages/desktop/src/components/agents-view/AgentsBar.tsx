import { memo, type ReactElement, type ReactNode } from "react";
import { ArchiveIcon, CheckIcon, LayoutDashboardIcon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { SidebarCollapsedChrome } from "@/components/SidebarCollapsedChrome";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import type { UnifiedAgentsPerRowSetting } from "@/components/UnifiedAgentsPerRowSetting";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import type { AgentsLayout } from "@/lib/agents-view/pane-geometry";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useUiTranslation } from "@/lib/i18n/ui";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { cn } from "@/lib/utils";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { GridTabs } from "./GridTabs";
import { LayoutControls } from "./LayoutControls";
import type { AgentsActions } from "./useAgentsActions";
import type { AgentsScreen } from "./useAgentsScreen";

interface AgentsBarProps {
  screen: AgentsScreen;
  columns: UnifiedAgentsPerRowSetting;
  actions: AgentsActions;
  /** The strip in miniature, the menu that adds an agent and the find field. */
  children: ReactNode;
}

/** One line: which grid, where its agents are, who to add or find, how they are laid out. */
export function AgentsBar({ screen, columns, actions, children }: AgentsBarProps): ReactElement {
  const { t } = useUiTranslation();
  const { collapsed, setCollapsed } = useSidebarCollapsed();
  const isComposing = useAgentsViewStore((state) => state.isComposing);
  return (
    <header
      data-feature-header
      data-agents-header
      data-window-control-safe
      className={cn(
        "titlebar-drag flex shrink-0 items-center gap-2.5 border-b border-border/40 bg-background px-3 desktop:px-6",
        HAS_MAC_WINDOW_CONTROLS ? "h-18" : "h-16",
      )}
    >
      <SidebarCollapsedChrome visible={collapsed} onExpand={() => setCollapsed(false)} />
      <h1 className="sr-only">{t("agents.view.title", "Agents")}</h1>
      <GridTabs tabs={screen.tabs} onShow={actions.showGrid} onCreate={actions.newGrid} />
      {isComposing ? (
        <div className="flex-1" />
      ) : (
        <>
          <ForMeButton count={screen.forMe} />
          {children}
          <TidyButton
            count={screen.tidyable.length}
            isFiltered={screen.isFiltered}
            onTidy={actions.tidy}
          />
          <LayoutControls columns={columns} onLayout={setLayout} />
        </>
      )}
      <ComposeButton isComposing={isComposing} onToggle={actions.toggleComposing} />
    </header>
  );
}

function setLayout(layout: AgentsLayout): void {
  useAgentsViewStore.getState().setLayout(layout);
}

/** Keep only the agents of the grid that wait for the user. */
const ForMeButton = memo(function ForMeButton({ count }: { count: number }): ReactElement {
  const { t } = useUiTranslation();
  const isOn = useAgentsViewStore((state) => state.onlyForMe);
  return (
    <ShortcutTooltip label={t("agents.view.forMe.hint", "Show only the agents that need you")}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-pressed={isOn}
        onClick={() => useAgentsViewStore.getState().setFilter({ onlyForMe: !isOn })}
        className="titlebar-no-drag h-8 gap-1.5 rounded-lg px-2.5 text-xs aria-pressed:border-primary/60 aria-pressed:bg-secondary"
      >
        {t("agents.view.scope.forMe", "For me")}
        <span
          className={cn(
            "text-[11px] tabular-nums",
            count > 0 ? "font-semibold text-(--acc-yellow)" : "opacity-70",
          )}
        >
          {count}
        </span>
      </Button>
    </ShortcutTooltip>
  );
});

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
        <span data-agents-bar-label>{t("agents.view.tidy.action", "Tidy up")}</span>
        <span className="tabular-nums opacity-70">{count}</span>
      </Button>
    </ShortcutTooltip>
  );
});

const ComposeButton = memo(function ComposeButton({
  isComposing,
  onToggle,
}: {
  isComposing: boolean;
  onToggle: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-compose");
  const label = isComposing
    ? t("agents.view.compose.done", "Done")
    : t("agents.view.compose.action", "Compose");
  const hint = isComposing
    ? t("agents.view.compose.doneHint", "Back to the conversations")
    : t("agents.view.compose.hint", "Choose who is in this grid");
  const Icon = isComposing ? CheckIcon : LayoutDashboardIcon;
  return (
    <ShortcutTooltip label={hint} keys={keys} alignRight>
      <Button
        {...guideAnchor("agents.compose")}
        type="button"
        variant={isComposing ? "default" : "outline"}
        size="sm"
        onClick={onToggle}
        aria-label={label}
        className="titlebar-no-drag h-8 gap-1.5 rounded-lg px-2.5 text-xs"
      >
        <Icon className="size-3.5" />
        <span data-agents-bar-label={isComposing ? undefined : true}>{label}</span>
      </Button>
    </ShortcutTooltip>
  );
});
