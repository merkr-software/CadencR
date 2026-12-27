import {
  ACTIVE_GRID_ID,
  gridMadeFor,
  uniqueName,
  type AgentsGrid,
  type GridSeed,
} from "@/lib/agents-view/agents-grid";
import type { FollowedGroup } from "@/lib/agents-view/followed-group";
import { addToScreen } from "@/lib/agents-view/screen-members";
import { translateUi } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { toastWithUndo } from "./agents-toasts";

/** What can be done to the grids from anywhere: a pane, a tab, the sidebar. */

/** A grid's name as the user reads it. */
export function gridTitle({ id, name }: Pick<AgentsGrid, "id" | "name">): string {
  if (id === ACTIVE_GRID_ID) return translateUi("agents.view.grids.active", "Active");
  return name || translateUi("agents.view.grids.new", "New grid");
}

/** Put an agent in a grid without leaving the one shown. */
export function sendToGrid(gridId: number, id: number): void {
  const { grids, editGrid } = useAgentsViewStore.getState();
  const grid = grids.find((candidate) => candidate.id === gridId);
  if (!grid) return;
  const name = gridTitle(grid);
  const wasThere = grid.screen.includes(id);
  const undo = editGrid(gridId, (current) => addToScreen(current, id));
  toastWithUndo(
    wasThere
      ? translateUi("agents.view.toast.alreadyIn", "Already in “{{name}}”", { name })
      : translateUi("agents.view.toast.addedTo", "Added to “{{name}}”", { name }),
    undo,
  );
}

/** Open a new grid that is named and complete. */
function openNamedGrid(name: string, seed: GridSeed): void {
  const { grids, createGrid } = useAgentsViewStore.getState();
  createGrid({ ...seed, name: uniqueName(name, grids), isAutoNamed: false });
}

export function openAgentGrid({ id, title }: { id: number; title: string }): void {
  openNamedGrid(title, { screen: [id], picked: [id] });
}

/** Show the grid made for this group, or make it. `picked` are in it from the start. */
export function openGroupGrid(group: FollowedGroup, picked: readonly number[] = []): void {
  const { grids, showGrid } = useAgentsViewStore.getState();
  const made = gridMadeFor(grids, group);
  if (made) showGrid(made.id);
  else openNamedGrid(group.name, { follows: [group], screen: picked, picked });
}
