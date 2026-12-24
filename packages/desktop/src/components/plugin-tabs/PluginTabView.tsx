import { memo, useState, type ReactElement } from "react";
import type { TabContext } from "@cadencr/tab-sdk/protocol";

import type { PluginTabSummary } from "@/api/generated";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import { pluginTabInstanceId } from "@/lib/plugin-tabs/instance-id";
import { refreshPluginTabsOrToast } from "@/lib/plugin-tabs/live-instances";
import { useOpenCustomTabProject } from "@/components/settings/custom-tabs/useOpenCustomTabProject";
import { useWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useDocumentVisible } from "@/hooks/useDocumentVisible";
import type { TabKind } from "@/stores/feature-layout-schema";
import {
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";

import { PluginTabActivityDialog } from "./PluginTabActivityDialog";
import { PluginTabExternalOpenDialog } from "./PluginTabExternalOpenDialog";
import { PluginTabOverlay } from "./PluginTabOverlay";
import { guestOverlayState, staticOverlayState } from "./plugin-tab-static-state";
import { usePluginIdentity } from "../plugin-surfaces/usePluginIdentity";
import { usePluginTabGuest } from "./usePluginTabGuest";
import { useActiveTabShortcuts } from "./useTabShortcuts";
import { usePluginTabNavigation } from "./usePluginTabNavigation";

export interface PluginTabViewProps {
  featureId: number;
  summary: PluginTabSummary;
  context: TabContext;
  /** The layout tab it renders under: `plugin:<id>`, or the built-in it replaces. */
  tab: TabKind;
}

/**
 * Body of a `plugin:<id>` tab, or of the built-in tab it replaces. A placeholder the native guest view is laid
 * over (§5.1); while there is no guest to show — loading, not built,
 * invalid, unavailable on this platform, off, failed, crashed, or outside
 * the desktop app — the placeholder renders that state instead and the view
 * stays hidden.
 */
export const PluginTabView = memo(function PluginTabView({
  featureId,
  summary,
  context,
  tab,
}: PluginTabViewProps): ReactElement {
  const instanceId = pluginTabInstanceId(featureId, summary.id);
  const desktop = pluginTabsAvailable();
  const blocked = staticOverlayState(summary, desktop);
  const tabVisible = useFeatureLayoutStore((state) =>
    isTabVisible(selectFeatureLayout(featureId)(state), tab),
  );
  const documentVisible = useDocumentVisible();
  // A workspace kept mounted but hidden (`WorkspacePool`) keeps its layout:
  // its guest view must go with it rather than stay over the one on screen.
  const workspaceActive = useWorkspaceActive();
  const [placeholder, setPlaceholder] = useState<HTMLDivElement | null>(null);
  const shortcuts = useActiveTabShortcuts(summary.shortcuts);
  const plugin = usePluginIdentity(summary, shortcuts);
  const guest = usePluginTabGuest({
    instanceId,
    featureId,
    plugin,
    context,
    live: blocked === null,
    visible: tabVisible && documentVisible && workspaceActive,
    placeholder,
    shortcuts,
  });
  const navigation = usePluginTabNavigation();
  const projectOpener = useOpenCustomTabProject();
  const overlay = blocked ?? guestOverlayState(guest.phase);
  // Without a guest, "Reload" re-reads the tab (a build the watcher missed, a fixed manifest).

  return (
    <div
      ref={setPlaceholder}
      data-plugin-tab={summary.id}
      data-plugin-tab-state={overlay?.kind ?? "ready"}
      className="relative h-full w-full overflow-hidden bg-background"
    >
      {overlay && (
        <div className="absolute inset-0 overflow-y-auto">
          <PluginTabOverlay
            state={overlay}
            name={summary.name}
            onReload={blocked ? refreshPluginTabsOrToast : guest.reload}
            onManage={navigation.openSettings}
            onOpenProject={() => projectOpener.open(summary.id)}
            openingProject={projectOpener.openingId === summary.id}
          />
        </div>
      )}
      {blocked === null && <PluginTabExternalOpenDialog instanceId={instanceId} />}
      <PluginTabActivityDialog instanceId={instanceId} featureId={featureId} summary={summary} />
    </div>
  );
});
