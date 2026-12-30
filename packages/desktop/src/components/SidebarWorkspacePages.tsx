import { useRef, type ReactElement } from "react";
import { RowSwipeHint } from "@/components/RowSwipeHint";
import { ActiveRowTap, ActiveSidebarSections } from "@/components/SidebarActiveFeature";
import { SidebarProjectCreation } from "@/components/SidebarProjectCreation";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSidebarWorkspaceSwipe } from "@/hooks/useSidebarWorkspaceSwipe";
import { useTheme } from "@/hooks/useTheme";
import {
  SidebarWorkspacePreviewContext,
  useActiveSidebarWorkspace,
} from "@/hooks/useSidebarWorkspaces";
import type { SidebarWorkspace, SidebarWorkspaceDirection } from "@/lib/sidebar-workspaces";
import { cn } from "@/lib/utils";

/** Each page owns its vertical scroll. The adjacent page only mounts during a swipe. */
export function SidebarWorkspacePages({
  canSwipe,
  listShown,
  showsSamples,
}: {
  canSwipe: boolean;
  listShown: boolean;
  showsSamples: boolean;
}): ReactElement {
  const trackRef = useRef<HTMLDivElement>(null);
  const activeWorkspace = useActiveSidebarWorkspace();
  const { themeForWorkspace } = useTheme();
  const preview = useSidebarWorkspaceSwipe(trackRef, canSwipe, themeForWorkspace);

  return (
    <SidebarProjectCreation>
      <div data-sidebar-scroll className="relative min-h-0 min-w-0 flex-1 overflow-clip">
        <div ref={trackRef} data-sidebar-workspace-track className="absolute inset-0">
          <WorkspacePage
            key={activeWorkspace.id}
            workspace={activeWorkspace}
            listShown={listShown}
            showsSamples={showsSamples}
          />
          {preview && (
            <WorkspacePage
              key={preview.workspace.id}
              workspace={preview.workspace}
              direction={preview.direction}
              showsSamples={showsSamples}
            />
          )}
        </div>
      </div>
    </SidebarProjectCreation>
  );
}

function WorkspacePage({
  workspace,
  direction,
  listShown = false,
  showsSamples,
}: {
  workspace: SidebarWorkspace;
  direction?: SidebarWorkspaceDirection;
  listShown?: boolean;
  showsSamples: boolean;
}): ReactElement {
  const preview = direction !== undefined;
  return (
    <div
      aria-hidden={preview || undefined}
      inert={preview || undefined}
      data-sidebar-workspace-page={preview ? "preview" : "active"}
      className={cn(
        "absolute inset-y-0 w-full",
        direction === -1 ? "-left-full" : direction === 1 ? "left-full" : "left-0",
      )}
    >
      <ScrollArea className="h-full">
        <SidebarWorkspacePreviewContext.Provider value={preview ? workspace : null}>
          <div className="flex min-w-0 flex-col pb-2">
            {!preview && !showsSamples && <RowSwipeHint listShown={listShown} />}
            <ActiveRowTap>
              <ActiveSidebarSections showsSamples={showsSamples} />
            </ActiveRowTap>
          </div>
        </SidebarWorkspacePreviewContext.Provider>
      </ScrollArea>
    </div>
  );
}
