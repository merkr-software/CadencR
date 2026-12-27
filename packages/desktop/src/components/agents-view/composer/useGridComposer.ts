import { useMemo } from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { isCoordinator } from "@/lib/agents-view/agents-filter";
import {
  ACTIVE_GRID_ID,
  addAll,
  addAt,
  autoName,
  followGroup,
  isFollowedBy,
  isFollowing,
  moveToEnd,
  newGrid,
  removeAll,
  settleGrid,
  unfollowGroup,
  uniqueName,
  type AgentsGrid,
  type GridSeed,
} from "@/lib/agents-view/agents-grid";
import type { FollowedGroup } from "@/lib/agents-view/followed-group";
import type { AgentsLayout } from "@/lib/agents-view/pane-geometry";
import { addToScreen } from "@/lib/agents-view/screen-members";
import { translateUi } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { currentGrid } from "@/stores/agents-view-types";
import { toastRemoved, toastWithUndo } from "../agents-toasts";
import { sendToGrid } from "../grid-gestures";
import type { AgentsData } from "../useAgentsData";

/** Every gesture of the composer on the grid shown; one stable object. */
export interface GridComposer {
  /** Put it in the grid, or take it off. */
  toggle: (id: number) => void;
  /** Put all of them in the grid, or take them all off once they are there. */
  toggleAll: (ids: readonly number[]) => void;
  /** Follow the group, or stop. */
  toggleFollow: (group: FollowedGroup) => void;
  /** Put it at the place of another one, which moves on; trade places if it was there. */
  dropOn: (id: number, overId: number) => void;
  moveToEnd: (id: number) => void;
  sendTo: (id: number, gridId: number) => void;
  rename: (name: string) => void;
  /** The user is done with the name: an empty one is found again, one already taken is numbered. */
  settleName: () => void;
  setLayout: (layout: AgentsLayout) => void;
  start: (seed: GridSeed) => void;
}

/** The members of the grid change at once; taking off, following and "all" can be undone. */
export function useGridComposer(data: AgentsData): GridComposer {
  const latest = useLatestRef(data);
  return useMemo<GridComposer>(() => {
    const store = useAgentsViewStore.getState;
    const current = (): AgentsGrid => currentGrid(store());
    const edit = (change: (grid: AgentsGrid) => AgentsGrid): (() => void) => {
      const { id } = current();
      const undo = store().editGrid(id, (grid) =>
        named(settleGrid(change(grid), latest.current), latest.current),
      );
      return () => {
        undo();
        store().editGrid(id, (grid) => named(grid, latest.current));
      };
    };
    const toggleAll = (ids: readonly number[]): void => {
      const { screen } = current();
      const { stateOf } = latest.current;
      const missing = ids.filter((id) => !screen.includes(id));
      if (missing.length > 0)
        toastAdded(
          missing.length,
          edit((grid) => addAll(grid, missing)),
        );
      else
        toastTakenOff(
          ids.length,
          edit((grid) => removeAll(grid, ids, stateOf)),
        );
    };
    const toggleFollow = (group: FollowedGroup): void => {
      const before = current();
      const { agents } = latest.current;
      const isFollowed = isFollowing(before, group);
      const undo = edit((grid) =>
        isFollowed ? unfollowGroup(grid, group, agents) : followGroup(grid, group, agents),
      );
      if (isFollowed) toastUnfollowed(group, undo);
      else toastFollowed(group, current().screen.length - before.screen.length, undo);
    };
    return {
      toggle: (id) => {
        const grid = current();
        const { agents, stateOf } = latest.current;
        if (!grid.screen.includes(id)) edit((now) => addToScreen(now, id));
        else {
          const undo = edit((now) => removeAll(now, [id], stateOf));
          toastRemoved(isFollowedBy(grid, agents.get(id)), undo);
        }
      },
      toggleAll,
      toggleFollow,
      dropOn: (id, overId) => {
        if (current().screen.includes(id)) store().swap(id, overId);
        else edit((grid) => addAt(grid, id, overId));
      },
      moveToEnd: (id) => void edit((grid) => moveToEnd(grid, id)),
      sendTo: (id, gridId) => {
        if (gridId === current().id) edit((grid) => addToScreen(grid, id));
        else sendToGrid(gridId, id);
      },
      rename: (name) => {
        store().editGrid(current().id, (grid) => ({ ...grid, name, isAutoNamed: false }));
      },
      settleName: () => {
        const { grids, editGrid, gridId } = store();
        const others = grids.filter((grid) => grid.id !== gridId);
        editGrid(gridId, (grid) => {
          const name = uniqueName(grid.name.trim(), others);
          return named(
            { ...grid, name, isAutoNamed: name === "" || grid.isAutoNamed },
            latest.current,
          );
        });
      },
      setLayout: (layout) => {
        const { agents } = latest.current;
        const leadId = current().screen.find((id) => {
          const agent = agents.get(id);
          return agent !== undefined && isCoordinator(agent);
        });
        store().setLayout(layout, leadId);
      },
      start: (seed) =>
        void edit(({ id, name, isAutoNamed }) =>
          // A name the user already gave it stays.
          newGrid(id, isAutoNamed ? seed : { ...seed, name, isAutoNamed }),
        ),
    };
  }, [latest]);
}

/** The grid under the name its content gives it, until the user names it. */
function named(grid: AgentsGrid, { agents }: AgentsData): AgentsGrid {
  if (!grid.isAutoNamed || grid.id === ACTIVE_GRID_ID) return grid;
  const { grids } = useAgentsViewStore.getState();
  const mixed = translateUi("agents.view.grids.mixed", "My selection");
  return { ...grid, name: autoName(grid, agents, grids, mixed) };
}

function toastAdded(count: number, undo: () => void): void {
  toastWithUndo(
    translateUi("agents.view.toast.added", "{{count}} agents added", {
      count,
      defaultValue_one: "{{count}} agent added",
    }),
    undo,
  );
}

function toastTakenOff(count: number, undo: () => void): void {
  toastWithUndo(
    translateUi("agents.view.toast.takenOff", "{{count}} agents taken off this grid", {
      count,
      defaultValue_one: "{{count}} agent taken off this grid",
    }),
    undo,
  );
}

function toastFollowed({ name }: FollowedGroup, count: number, undo: () => void): void {
  toastWithUndo(
    count > 0
      ? translateUi(
          "agents.view.toast.followedWith",
          "{{count}} agents added. The next ones of “{{name}}” come by themselves.",
          {
            count,
            name,
            defaultValue_one:
              "{{count}} agent added. The next ones of “{{name}}” come by themselves.",
          },
        )
      : translateUi("agents.view.toast.followed", "The agents of “{{name}}” come by themselves.", {
          name,
        }),
    undo,
  );
}

function toastUnfollowed({ name }: FollowedGroup, undo: () => void): void {
  toastWithUndo(
    translateUi(
      "agents.view.toast.unfollowed",
      "“{{name}}” is no longer followed. The agents you picked stay.",
      { name },
    ),
    undo,
  );
}
