import { useMemo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { LayoutGridIcon, NetworkIcon, PlusIcon } from "lucide-react";
import { useListActiveFeatures, type Feature } from "@/api/generated";
import {
  ContextMenuActionItem,
  ContextMenuSubActionTrigger,
} from "@/components/ContextMenuActionItem";
import {
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
} from "@/components/ui/context-menu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { ACTIVE_GRID_ID } from "@/lib/agents-view/agents-grid";
import { missionGroup, projectGroup } from "@/lib/agents-view/followed-group";
import { missionsOf, type Mission } from "@/lib/agents-view/missions";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { gridTitle, openAgentGrid, openGroupGrid, sendToGrid } from "./grid-gestures";

/** Open the Agents page on a grid made from the sidebar. */
function useOpenGridPage(): (prepare: () => void) => () => void {
  const navigate = useNavigate();
  return (prepare) => () => {
    prepare();
    void navigate({ to: "/agents" });
  };
}

/**
 * Show the project's agents side by side, in the grid that follows it. Null on a
 * phone: the Agents page is a desktop page.
 */
export function useOpenProjectGrid(project: { id: number; name: string }): (() => void) | null {
  const open = useOpenGridPage();
  return useIsMobile() ? null : open(() => openGroupGrid(projectGroup(project)));
}

/**
 * The sidebar's "Open in a grid": a new one, the agent's whole mission, or one
 * already made. Nothing on a phone, like for a project.
 */
export function OpenInGridMenu({ feature }: { feature: Feature }): ReactElement | null {
  const { t } = useUiTranslation();
  if (useIsMobile()) return null;
  return (
    <ContextMenuSub>
      <ContextMenuSubActionTrigger icon={LayoutGridIcon}>
        {t("agents.view.sidebar.openInGrid", "Open in a grid")}
      </ContextMenuSubActionTrigger>
      <ContextMenuSubContent className="max-h-(--radix-context-menu-content-available-height) max-w-72 overflow-y-auto">
        <GridChoices feature={feature} />
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

function GridChoices({ feature }: { feature: Feature }): ReactElement {
  const { t } = useUiTranslation();
  const grids = useAgentsViewStore((state) => state.grids);
  const own = grids.filter((grid) => grid.id !== ACTIVE_GRID_ID);
  const mission = useMission(feature.id);
  const open = useOpenGridPage();
  const { id } = feature;
  return (
    <>
      <ContextMenuActionItem icon={PlusIcon} onSelect={open(() => openAgentGrid(feature))}>
        {t("agents.view.grids.create", "New grid")}
      </ContextMenuActionItem>
      {mission && (
        <ContextMenuActionItem
          icon={NetworkIcon}
          onSelect={open(() => openGroupGrid(missionGroup(mission), mission.picked))}
        >
          {t("agents.view.sidebar.missionGrid", "Its mission")}
        </ContextMenuActionItem>
      )}
      {own.length > 0 && <ContextMenuSeparator />}
      {own.map((grid) => (
        <ContextMenuActionItem
          key={grid.id}
          onSelect={open(() => {
            sendToGrid(grid.id, id);
            useAgentsViewStore.getState().showGrid(grid.id);
          })}
        >
          {gridTitle(grid)}
        </ContextMenuActionItem>
      ))}
    </>
  );
}

/**
 * The mission the agent belongs to; null when it works alone. Its coordinator and
 * the agent are picked: they show even at rest, the others as they work.
 */
function useMission(id: number): (Mission & { picked: readonly number[] }) | null {
  const { data } = useListActiveFeatures();
  return useMemo(() => {
    const features = new Map(data?.map((feature) => [feature.id, feature]));
    const mission = missionsOf(features).get(id);
    if (!mission?.name) return null;
    const picked = [mission.id, id].filter((one) => features.has(one));
    return { ...mission, picked: [...new Set(picked)] };
  }, [data, id]);
}
