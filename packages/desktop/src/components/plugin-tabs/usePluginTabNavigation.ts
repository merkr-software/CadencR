import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";

import { PLUGINS_SECTION_ID } from "@/components/settings/custom-tabs/custom-tab-model";

export interface PluginTabNavigation {
  /** Settings → Plugins. */
  openSettings: () => void;
  /** Settings → Plugins with the create dialog open. */
  openCreate: () => void;
}

export function usePluginTabNavigation(): PluginTabNavigation {
  const navigate = useNavigate();
  const openSettings = useCallback(() => {
    void navigate({ to: "/settings", search: { section: PLUGINS_SECTION_ID } });
  }, [navigate]);
  const openCreate = useCallback(() => {
    void navigate({
      to: "/settings",
      search: { section: PLUGINS_SECTION_ID, action: "create" },
    });
  }, [navigate]);
  return useMemo(() => ({ openSettings, openCreate }), [openCreate, openSettings]);
}
