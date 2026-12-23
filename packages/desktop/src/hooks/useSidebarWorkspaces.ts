import { createContext, useContext } from "react";
import {
  DEFAULT_SIDEBAR_WORKSPACE,
  DEFAULT_SIDEBAR_WORKSPACE_CONFIGURATION,
  DEFAULT_SIDEBAR_WORKSPACE_ID,
  findSidebarWorkspace,
  type SidebarWorkspace,
  type SidebarWorkspaceConfiguration,
  type SidebarWorkspacePreferences,
  type SidebarWorkspaceSelectionOptions,
} from "@/lib/sidebar-workspaces";

interface SidebarWorkspaces extends SidebarWorkspaceConfiguration {
  activeWorkspace: SidebarWorkspace;
  error: string | null;
  isLoading: boolean;
  isSaving: boolean;
  setActiveWorkspace: (id: string, options?: SidebarWorkspaceSelectionOptions) => void;
  saveWorkspace: (
    preferences: SidebarWorkspacePreferences,
    existing?: SidebarWorkspace,
  ) => Promise<boolean>;
  moveProject: (projectId: number, workspaceId: string) => Promise<boolean>;
}

export const SidebarWorkspacesContext = createContext<SidebarWorkspaces>({
  ...DEFAULT_SIDEBAR_WORKSPACE_CONFIGURATION,
  activeWorkspace: DEFAULT_SIDEBAR_WORKSPACE,
  error: null,
  isLoading: false,
  isSaving: false,
  setActiveWorkspace: () => undefined,
  saveWorkspace: async () => false,
  moveProject: async () => false,
});

export const SidebarWorkspacePreviewContext = createContext<SidebarWorkspace | null>(null);

export function useSidebarWorkspacePreview(): SidebarWorkspace | null {
  return useContext(SidebarWorkspacePreviewContext);
}

export function useSidebarWorkspaces(): SidebarWorkspaces {
  return useContext(SidebarWorkspacesContext);
}

export function useActiveSidebarWorkspace(): SidebarWorkspace {
  return useSidebarWorkspaces().activeWorkspace;
}

export function useProjectSidebarWorkspace(projectId: number | null | undefined): SidebarWorkspace {
  const workspaces = useSidebarWorkspaces();
  if (projectId == null) return workspaces.activeWorkspace;
  return findSidebarWorkspace(
    workspaces,
    workspaces.projectWorkspaceIds[projectId] ?? DEFAULT_SIDEBAR_WORKSPACE_ID,
  );
}
