import {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { GroupedVirtuoso, type GroupedVirtuosoHandle } from "react-virtuoso";
import {
  ACTIVE_GRID_ID,
  isFollowing,
  membershipOf,
  type AgentsGrid,
} from "@/lib/agents-view/agents-grid";
import type { Grouping, ListedGroup } from "@/lib/agents-view/composer-list";
import { groupKey } from "@/lib/agents-view/followed-group";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { AgentsData } from "../useAgentsData";
import { ComposerGroupHeader, FollowButton } from "./ComposerGroupHeader";
import { ComposerListRow } from "./ComposerListRow";
import { ComposerSearch } from "./ComposerSearch";
import type { GridComposer } from "./useGridComposer";
import { useListedAgents, type ListedAgents } from "./useListedAgents";

interface ComposerListProps {
  searchRef: RefObject<HTMLInputElement | null>;
  data: AgentsData;
  grid: AgentsGrid;
  composer: GridComposer;
  isDropTarget: boolean;
  /** The agent under the pointer, to show where it is on the plan. */
  onPoint: (id: number | null) => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
  onDone: () => void;
}

/** Every agent, in groups: click them one by one, or follow a whole group. */
export const ComposerList = memo(function ComposerList(props: ComposerListProps): ReactElement {
  const { searchRef, data, grid, composer, isDropTarget, onPoint, onDragStart, onDone } = props;
  const { t } = useUiTranslation();
  const listId = useId();
  const listRef = useRef<GroupedVirtuosoHandle>(null);
  const [query, setQuery] = useState("");
  const [grouping, setGrouping] = useState<Grouping>(() =>
    data.facts.some((agent) => agent.missionName !== null) ? "mission" : "project",
  );
  const listed = useListedAgents(data, query, grouping);
  const { groups, rows, counts } = listed;
  const cursor = useCursor(listed, query, listRef);
  useEffect(() => searchRef.current?.focus({ preventScroll: true }), [searchRef]);
  // A list that changes under the pointer sends no event for the row that left.
  useEffect(() => () => onPoint(null), [grouping, onPoint, query]);

  const rowId = useCallback((id: number): string => `${listId}-${id}`, [listId]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const run = keyAction(event);
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  };
  const keyAction = ({ key, shiftKey }: KeyboardEvent): (() => void) | null => {
    if (key === "ArrowDown") return () => cursor.move(1);
    if (key === "ArrowUp") return () => cursor.move(-1);
    if (key === "Escape") return query === "" ? onDone : () => setQuery("");
    if (key !== "Enter") return null;
    return () => {
      const found = groups[0]?.agents;
      if (shiftKey && query.trim() !== "" && found) {
        composer.toggleAll(found.map((agent) => agent.id));
      } else if (cursor.id !== null) composer.toggle(cursor.id);
    };
  };
  const isNobody = rows.length === 0;
  return (
    <aside
      data-composer-list
      aria-label={t("agents.view.compose.listLabel", "All agents")}
      className={cn(
        "relative flex w-81 shrink-0 flex-col border-r border-border/40",
        // Over the group headers that stick, which have a ground of their own.
        isDropTarget &&
          "after:pointer-events-none after:absolute after:inset-0 after:z-20 after:border-2 after:border-destructive",
      )}
    >
      <ComposerSearch
        {...{ query, listId, grouping, onKeyDown }}
        inputRef={searchRef}
        currentRowId={cursor.id === null ? undefined : rowId(cursor.id)}
        onQuery={setQuery}
        onGrouping={setGrouping}
      />
      <div
        id={listId}
        role="grid"
        aria-multiselectable="true"
        aria-label={t("agents.view.compose.listLabel", "All agents")}
        className="min-h-0 flex-1"
      >
        {isNobody ? (
          <NobodyFound group={groups[0]} grid={grid} composer={composer} />
        ) : (
          <GroupedVirtuoso
            // Another list starts from its top.
            key={query.trim() === "" ? grouping : "search"}
            ref={listRef}
            groupCounts={counts}
            increaseViewportBy={200}
            computeItemKey={(index) => itemKey(index, listed)}
            groupContent={(index) => (
              <GroupHeader listed={groups[index]} grid={grid} composer={composer} />
            )}
            itemContent={(index) => {
              const agent = rows[index];
              const feature = agent && data.features.get(agent.id);
              if (!feature) return null;
              return (
                <ComposerListRow
                  rowId={rowId(agent.id)}
                  feature={feature}
                  projectName={agent.projectName}
                  state={agent.state}
                  membership={membershipOf(grid, agent.id)}
                  isCurrent={cursor.id === agent.id}
                  onToggle={composer.toggle}
                  onPoint={onPoint}
                  onDragStart={onDragStart}
                />
              );
            }}
          />
        )}
      </div>
    </aside>
  );
});

/** The row the arrow keys are on; typing puts it on the first one found. */
function useCursor(
  { rows }: ListedAgents,
  query: string,
  listRef: RefObject<GroupedVirtuosoHandle | null>,
): { id: number | null; move: (step: 1 | -1) => void } {
  const [movedTo, setMovedTo] = useState<{ id: number; query: string } | null>(null);
  const isThere = movedTo?.query === query && rows.some((agent) => agent.id === movedTo.id);
  const first = query.trim() === "" ? null : (rows[0]?.id ?? null);
  const id = isThere ? movedTo.id : first;
  return {
    id,
    move: (step) => {
      if (rows.length === 0) return;
      const from = rows.findIndex((agent) => agent.id === id);
      const start = from < 0 && step < 0 ? 0 : from;
      const index = (start + step + rows.length) % rows.length;
      setMovedTo({ id: rows[index].id, query });
      listRef.current?.scrollIntoView({ index });
    },
  };
}

function GroupHeader({
  listed,
  grid,
  composer,
}: {
  listed: ListedGroup | undefined;
  grid: AgentsGrid;
  composer: GridComposer;
}): ReactElement | null {
  if (!listed) return null;
  const { group, agents } = listed;
  return (
    <ComposerGroupHeader
      listed={listed}
      isFollowed={isFollowing(grid, group)}
      isAllIn={agents.every((agent) => grid.screen.includes(agent.id))}
      onFollow={grid.id === ACTIVE_GRID_ID ? null : () => composer.toggleFollow(group)}
      onToggleAll={() => composer.toggleAll(agents.map((agent) => agent.id))}
    />
  );
}

/** No open agent matches; the next ones can still be followed. */
function NobodyFound({
  group: listed,
  grid,
  composer,
}: {
  group: ListedGroup | undefined;
  grid: AgentsGrid;
  composer: GridComposer;
}): ReactElement {
  const { t } = useUiTranslation();
  const canFollow = listed?.canFollow === true && grid.id !== ACTIVE_GRID_ID;
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-4 text-[13px] text-muted-foreground">
      <p role="status" className="text-pretty">
        {listed
          ? t("agents.view.compose.nobodyFound", "No open agent matches.")
          : t("agents.view.empty.noneTitle", "No agents yet")}
        {canFollow &&
          ` ${t("agents.view.compose.followAnyway", "You can still follow this search.")}`}
      </p>
      {canFollow && (
        <FollowButton
          isFollowed={isFollowing(grid, listed.group)}
          name={listed.group.name}
          onFollow={() => composer.toggleFollow(listed.group)}
        />
      )}
    </div>
  );
}

/** Virtuoso counts the headers among the items. */
function itemKey(index: number, { groups }: ListedAgents): string | number {
  let left = index;
  for (const { group, agents } of groups) {
    if (left === 0) return groupKey(group);
    if (left <= agents.length) return agents[left - 1].id;
    left -= agents.length + 1;
  }
  return index;
}
