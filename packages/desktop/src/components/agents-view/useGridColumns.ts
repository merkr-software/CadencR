import { useMemo } from "react";
import {
  useUnifiedAgentsPerRowSetting,
  type UnifiedAgentsPerRowSetting,
} from "@/components/UnifiedAgentsPerRowSetting";
import { ACTIVE_GRID_ID } from "@/lib/agents-view/agents-grid";
import { useAgentsViewStore, useCurrentGrid } from "@/stores/agents-view-store";

/**
 * The most columns of the grid shown. The first grid keeps the workspace's
 * setting; the others start from it, and have their own once it is changed there.
 */
export function useGridColumns(): UnifiedAgentsPerRowSetting {
  const setting = useUnifiedAgentsPerRowSetting();
  const gridId = useCurrentGrid((grid) => grid.id);
  const columns = useCurrentGrid((grid) => grid.columns);
  return useMemo(() => {
    if (gridId === ACTIVE_GRID_ID) return setting;
    return {
      value: columns ?? setting.value,
      isLoading: columns === null && setting.isLoading,
      isSaving: false,
      setValue: (value) => {
        useAgentsViewStore.getState().editGrid(gridId, (grid) => ({ ...grid, columns: value }));
      },
    };
  }, [columns, gridId, setting]);
}
