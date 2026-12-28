import { memo, useEffect, type ReactElement } from "react";
import { PlusIcon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { watchSize } from "@/hooks/useContentOverflow";
import { scrollEdgeFade, useScrollEdges } from "@/hooks/useScrollEdges";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { gridTitle } from "./grid-gestures";
import type { GridTab } from "./useAgentsScreen";

interface GridTabsProps {
  tabs: readonly GridTab[];
  onShow: (id: number) => void;
  onCreate: () => void;
}

/** The user's grids, side by side; an agent can be dropped on one of them. */
export const GridTabs = memo(function GridTabs({
  tabs,
  onShow,
  onCreate,
}: GridTabsProps): ReactElement {
  const { t } = useUiTranslation();
  const gridId = useAgentsViewStore((state) => state.gridId);
  // A filter looks among every agent: none of the grids is what the page shows.
  const isFiltered = useAgentsViewStore((state) => state.chips.length > 0);
  const { ref, element, edges } = useScrollEdges();
  // The tab in use stays in view, also when the bar leaves less room (as
  // composing ends). `useScrollEdges` watches the scroller: this, what holds it.
  useEffect(() => {
    if (!element?.parentElement) return;
    return watchSize(element.parentElement, () =>
      element
        .querySelector(`[data-grid-tab="${gridId}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  }, [element, gridId, tabs.length]);
  const newKeys = useShortcutKeys("agents-new-grid");
  const newLabel = t("agents.view.grids.create", "New grid");
  return (
    <div
      {...guideAnchor("agents.grids")}
      className="titlebar-no-drag flex min-w-28 shrink items-center gap-1"
    >
      <ToggleGroup
        ref={ref}
        type="single"
        value={isFiltered ? "" : String(gridId)}
        // Clicking the one in use shows it whole again.
        onValueChange={(next) => onShow(next === "" ? gridId : Number(next))}
        aria-label={t("agents.view.grids.label", "Your grids")}
        className="agents-grid-tabs min-w-0 flex-nowrap scroll-px-8 overflow-x-auto rounded-lg"
        style={scrollEdgeFade(edges, "0rem", "2rem")}
      >
        <div className="flex w-max">
          {tabs.map((tab) => (
            <Tab key={tab.id} {...tab} />
          ))}
        </div>
      </ToggleGroup>
      <ShortcutTooltip label={newLabel} keys={newKeys}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onCreate}
          aria-label={newLabel}
          className="size-7 shrink-0 rounded-md text-muted-foreground"
        >
          <PlusIcon className="size-4" />
        </Button>
      </ShortcutTooltip>
    </div>
  );
});

const Tab = memo(function Tab({ id, name, count, calling }: GridTab): ReactElement {
  const { t } = useUiTranslation();
  const title = gridTitle({ id, name });
  const waiting = t("agents.view.grids.calling", "{{count}} waiting for you or failed", {
    count: calling,
  });
  return (
    <ToggleGroupItem
      value={String(id)}
      data-grid-tab={id}
      title={calling > 0 ? `${title}\n${waiting}` : title}
      className="h-6.5 max-w-44 shrink-0 gap-1.5 px-2.5"
    >
      <span className="truncate">{title}</span>
      <span className="text-[11px] tabular-nums opacity-70">{count}</span>
      {calling > 0 && (
        <span
          aria-label={waiting}
          className="min-w-4 rounded-full bg-(--acc-yellow) px-1 text-center text-[10px] leading-4 font-bold text-background tabular-nums"
        >
          {calling}
        </span>
      )}
    </ToggleGroupItem>
  );
});
