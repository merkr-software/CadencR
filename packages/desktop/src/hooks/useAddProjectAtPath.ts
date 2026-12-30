import { translateUi } from "@/lib/i18n/ui";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getGetProjectSettingsQueryKey,
  getListProjectsQueryKey,
  useCreateProject,
  useSetProjectSetting,
  type Project,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { PROJECT_COLORS } from "@/lib/project-colors";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import {
  DEFAULT_SIDEBAR_WORKSPACE_ID,
  findSidebarWorkspace,
  sidebarWorkspaceLabel,
  type SidebarWorkspace,
} from "@/lib/sidebar-workspaces";

/** A project's default name: its folder's name. */
export function projectNameFromPath(folder: string): string {
  return folder.split("/").filter(Boolean).pop() ?? folder;
}

/**
 * Gives a new project its palette color. A failure only warns: the project
 * exists either way.
 */
function useAssignProjectColor(): (project: Project) => Promise<void> {
  const queryClient = useQueryClient();
  const { mutateAsync: setProjectSetting } = useSetProjectSetting();
  return useCallback(
    async (project: Project) => {
      const color = PROJECT_COLORS[project.id % PROJECT_COLORS.length];
      try {
        await setProjectSetting({ id: project.id, data: { key: "color", value: color } });
        await queryClient.invalidateQueries({
          queryKey: getGetProjectSettingsQueryKey(project.id),
        });
      } catch (error) {
        toast.error(
          translateUi(
            "project.addAtPath.settingFailed",
            "Could not save project setting: {{error}}",
            { error: apiErrorMessage(error, translateUi("common.unknownError", "Unknown error")) },
          ),
        );
      }
    },
    [queryClient, setProjectSetting],
  );
}

/**
 * Finalizes an added or cloned project. An unconfirmed workspace assignment
 * rejects with a partial-failure message after refreshing the project list
 * and assigning the palette color.
 */
export function useFinalizeNewProject() {
  const queryClient = useQueryClient();
  const assignColor = useAssignProjectColor();
  const configuration = useSidebarWorkspaces();
  const { moveProject } = configuration;
  const defaultWorkspace = findSidebarWorkspace(configuration, DEFAULT_SIDEBAR_WORKSPACE_ID);
  return useCallback(
    async (project: Project, workspace: SidebarWorkspace) => {
      const assigned =
        workspace.id === DEFAULT_SIDEBAR_WORKSPACE_ID ||
        (await moveProject(project.id, workspace.id));
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      await assignColor(project);
      if (!assigned) {
        throw new Error(
          translateUi(
            "project.addAtPath.workspaceAssignmentFailed",
            "Created {{project}}. Could not assign it to {{workspace}}. Unassigned projects appear in {{defaultWorkspace}}.",
            {
              project: project.name,
              workspace: sidebarWorkspaceLabel(workspace, translateUi),
              defaultWorkspace: sidebarWorkspaceLabel(defaultWorkspace, translateUi),
            },
          ),
        );
      }
    },
    [assignColor, defaultWorkspace, moveProject, queryClient],
  );
}

/** Adds a folder to the workspace that was active when the add started. */
export function useAddProjectAtPath(): (folder: string) => Promise<Project> {
  const { mutateAsync: createProject } = useCreateProject();
  const { activeWorkspace } = useSidebarWorkspaces();
  const finalize = useFinalizeNewProject();
  return useCallback(
    async (folder: string) => {
      const project = await createProject({
        data: { name: projectNameFromPath(folder), path: folder },
      });
      await finalize(project, activeWorkspace);
      return project;
    },
    [activeWorkspace, createProject, finalize],
  );
}
