import { useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { listenForSidebarWorkspaceSwipe } from "@/lib/sidebar-workspace-swipe";
import { sidebarWorkspaceSwipeAppearance } from "@/lib/sidebar-workspace-swipe-appearance";
import {
  sidebarWorkspaceNeighbors,
  type SidebarWorkspace,
  type SidebarWorkspaceDirection,
} from "@/lib/sidebar-workspaces";
import type { ThemeDefinition } from "@/lib/themes";

interface WorkspacePreview {
  workspace: SidebarWorkspace;
  direction: SidebarWorkspaceDirection;
}

export function useSidebarWorkspaceSwipe(
  trackRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  themeForWorkspace: (workspace: SidebarWorkspace) => ThemeDefinition,
): WorkspacePreview | null {
  const { activeWorkspace, setActiveWorkspace, workspaces, isLoading, error } =
    useSidebarWorkspaces();
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const canSwipe = enabled && !isLoading && !error && workspaces.length > 1;

  useLayoutEffect(() => {
    const track = trackRef.current;
    const sidebar = track?.closest<HTMLElement>("[data-app-sidebar]");
    if (!canSwipe || !track || !sidebar) return;

    const neighbors = sidebarWorkspaceNeighbors(workspaces, activeWorkspace.id);
    if (!neighbors) return;
    const appearance = sidebarWorkspaceSwipeAppearance(sidebar);
    let nextAppearance: SidebarWorkspace | undefined;
    const stop = listenForSidebarWorkspaceSwipe(sidebar, track, {
      showNeighbor: (direction) => {
        const workspace = neighbors[direction];
        nextAppearance = workspace;
        setPreview({ workspace, direction });
      },
      paint: (progress) => {
        if (nextAppearance) {
          appearance.preview(nextAppearance.id, themeForWorkspace(nextAppearance));
          nextAppearance = undefined;
        }
        appearance.paint(progress);
      },
      finish: (direction) => {
        if (!direction) {
          appearance.clear();
          setPreview(null);
          return;
        }
        // The list, icons, and colors have already reached the endpoint.
        appearance.commit(() => {
          flushSync(() => {
            setPreview(null);
            setActiveWorkspace(neighbors[direction].id, { animate: false });
          });
        });
      },
    });
    return () => {
      stop();
      appearance.clear();
      setPreview(null);
    };
  }, [activeWorkspace.id, canSwipe, setActiveWorkspace, themeForWorkspace, trackRef, workspaces]);

  return canSwipe && preview?.workspace.id !== activeWorkspace.id ? preview : null;
}
