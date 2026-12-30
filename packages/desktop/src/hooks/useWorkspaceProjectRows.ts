import { useMemo } from "react";
import { useSidebarWorkspacePreview, useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { DEFAULT_SIDEBAR_WORKSPACE_ID } from "@/lib/sidebar-workspaces";

/** Whether the active workspace changes the project's otherwise global list. */
export function useHasWorkspaceProjectScope(): boolean {
  const { workspaces, activeWorkspace, projectWorkspaceIds } = useSidebarWorkspaces();
  const workspace = useSidebarWorkspacePreview() ?? activeWorkspace;
  return (
    workspace.id !== DEFAULT_SIDEBAR_WORKSPACE_ID ||
    (workspaces.length > 1 && Object.keys(projectWorkspaceIds).length > 0)
  );
}

/** Keep sidebar rows whose project is assigned to this workspace. */
export function useWorkspaceProjectRows<T>(
  rows: readonly T[],
  projectIdOf: (row: T) => number,
  enabled = true,
): readonly T[] {
  const { workspaces, activeWorkspace, projectWorkspaceIds } = useSidebarWorkspaces();
  const workspaceId = (useSidebarWorkspacePreview() ?? activeWorkspace).id;
  return useMemo(() => {
    if (!enabled || workspaces.length < 2) return rows;
    const workspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    return rows.filter((row) => {
      const assignment = projectWorkspaceIds[projectIdOf(row)];
      const id = workspaceIds.has(assignment) ? assignment : DEFAULT_SIDEBAR_WORKSPACE_ID;
      return id === workspaceId;
    });
  }, [enabled, projectIdOf, projectWorkspaceIds, rows, workspaceId, workspaces]);
}

export function featureProjectId(feature: { project_id: number }): number {
  return feature.project_id;
}

export function nestedFeatureProjectId(row: { feature: { project_id: number } }): number {
  return row.feature.project_id;
}
