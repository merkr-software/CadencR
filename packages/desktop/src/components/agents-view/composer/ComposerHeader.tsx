import { memo, type KeyboardEvent, type ReactElement } from "react";
import { CheckIcon, RssIcon, Trash2Icon, XIcon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import type { UnifiedAgentsPerRowSetting } from "@/components/UnifiedAgentsPerRowSetting";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ACTIVE_GRID_ID, type AgentsGrid } from "@/lib/agents-view/agents-grid";
import { groupKey, type FollowedGroup } from "@/lib/agents-view/followed-group";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { gridTitle } from "../grid-gestures";
import { LayoutControls } from "../LayoutControls";
import type { GridComposer } from "./useGridComposer";

/** The grid being composed: its name, its look, and who comes to it by itself. */
export const ComposerHeader = memo(function ComposerHeader({
  grid,
  columns,
  composer,
  onDelete,
}: {
  grid: AgentsGrid;
  columns: UnifiedAgentsPerRowSetting;
  composer: GridComposer;
  onDelete: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const isActiveGrid = grid.id === ACTIVE_GRID_ID;
  const deleteLabel = t("agents.view.compose.delete", "Delete this grid");
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border/40 px-4 py-2">
      <div className="flex items-center gap-2">
        {isActiveGrid ? (
          <h2 className="min-w-0 flex-1 truncate text-[15px] leading-8 font-semibold">
            {gridTitle(grid)}
          </h2>
        ) : (
          <GridName name={grid.name} composer={composer} />
        )}
        <LayoutControls columns={columns} onLayout={composer.setLayout} />
        {!isActiveGrid && (
          <ShortcutTooltip label={deleteLabel} alignRight>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={deleteLabel}
              onClick={onDelete}
              className="size-8 rounded-lg text-muted-foreground"
            >
              <Trash2Icon className="size-4" />
            </Button>
          </ShortcutTooltip>
        )}
      </div>
      <Follows grid={grid} onUnfollow={composer.toggleFollow} />
    </div>
  );
});

function GridName({ name, composer }: { name: string; composer: GridComposer }): ReactElement {
  const { t } = useUiTranslation();
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.blur();
  };
  return (
    <Input
      value={name}
      onChange={(event) => composer.rename(event.target.value)}
      onBlur={composer.settleName}
      onKeyDown={onKeyDown}
      aria-label={t("agents.view.compose.name", "Name of the grid")}
      placeholder={t("agents.view.grids.new", "New grid")}
      className="-ml-2 h-8 flex-1 border-transparent px-2 text-[15px] font-semibold shadow-none hover:border-input md:text-[15px]"
    />
  );
}

function Follows({
  grid,
  onUnfollow,
}: {
  grid: AgentsGrid;
  onUnfollow: (group: FollowedGroup) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { follows, picked } = grid;
  return (
    <div className="flex min-h-6.5 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {follows.length > 0 && <span>{t("agents.view.compose.follows", "Follows")}</span>}
      {follows.map((group) => (
        <FollowChip key={groupKey(group)} group={group} onUnfollow={onUnfollow} />
      ))}
      {follows.length === 0 && <span className="text-pretty">{hintOf(grid, t)}</span>}
      {picked.length > 0 && (
        <span className="ml-auto flex items-center gap-1.5">
          <CheckIcon className="size-3.5 text-primary" aria-hidden />
          {t("agents.view.compose.picked", "{{count}} agents picked", {
            count: picked.length,
            defaultValue_one: "{{count}} agent picked",
          })}
        </span>
      )}
    </div>
  );
}

function hintOf(grid: AgentsGrid, t: UiTranslator): string {
  if (grid.id === ACTIVE_GRID_ID) {
    return t(
      "agents.view.compose.activeHint",
      "Every agent that works or waits for you comes here by itself.",
    );
  }
  return grid.screen.length > 0
    ? t(
        "agents.view.compose.noFollowHint",
        "Nobody comes to this grid by itself. Follow a group and its next agents will.",
      )
    : t("agents.view.compose.startHint", "Pick agents in the list, or start from one of these.");
}

function FollowChip({
  group,
  onUnfollow,
}: {
  group: FollowedGroup;
  onUnfollow: (group: FollowedGroup) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = t("agents.view.compose.unfollow", "Stop following “{{name}}”", {
    name: group.name,
  });
  return (
    <span className="flex h-6 max-w-72 items-center gap-1.5 rounded-md bg-primary/12 pr-0.5 pl-2 text-foreground">
      <RssIcon className="size-3 shrink-0 text-primary" aria-hidden />
      <span title={group.name} className="truncate font-medium">
        {group.name}
      </span>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => onUnfollow(group)}
        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <XIcon className="size-3" />
      </button>
    </span>
  );
}
