import type { ReactElement } from "react";
import { LayoutGridIcon, PlusIcon } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { ACTIVE_GRID_ID } from "@/lib/agents-view/agents-grid";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { gridTitle } from "./grid-gestures";
import type { AgentsActions } from "./useAgentsActions";

/** A pane's "Add to another grid": what dropping it on a tab does, from the keyboard. */
export function AddToGridMenu({
  featureId,
  actions,
}: {
  featureId: number;
  actions: AgentsActions;
}): ReactElement {
  const { t } = useUiTranslation();
  const grids = useAgentsViewStore((state) => state.grids);
  const gridId = useAgentsViewStore((state) => state.gridId);
  const others = grids.filter((grid) => grid.id !== ACTIVE_GRID_ID && grid.id !== gridId);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <LayoutGridIcon />
        {t("agents.view.pane.addToGrid", "Add to another grid")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) max-w-72 overflow-y-auto">
        {others.map((grid) => (
          <DropdownMenuItem key={grid.id} onSelect={() => actions.sendTo(featureId, grid.id)}>
            <span className="truncate">{gridTitle(grid)}</span>
          </DropdownMenuItem>
        ))}
        {others.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem onSelect={() => actions.openAlone(featureId)}>
          <PlusIcon />
          {t("agents.view.grids.create", "New grid")}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
