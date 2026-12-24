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
} from "@/lib/sidebar-workspaces";

/** A project's default name: its folder's name. */
export function projectNameFromPath(folder: string): string {
  return folder.split("/").filter(Boolean).pop() ?? folder;
}

/**
 * Gives a new project its palette color. A failure only warns: the project
 * exists either way.
 */
export function useAssignProjectColor(): (project: Project) => Promise<void> {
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
 * Adds `folder` as a project in the active workspace and assigns a palette
 * color. An unconfirmed workspace assignment rejects with a partial-failure
 * message after updating the project list and saving the color.
 */
export function useAddProjectAtPath(): (folder: string) => Promise<Project> {
  const queryClient = useQueryClient();
  const { mutateAsync: createProject } = useCreateProject();
  const assignColor = useAssignProjectColor();
  const configuration = useSidebarWorkspaces();
  const { activeWorkspace, moveProject } = configuration;
  const defaultWorkspace = findSidebarWorkspace(configuration, DEFAULT_SIDEBAR_WORKSPACE_ID);
  return useCallback(
    async (folder: string) => {
      const project = await createProject({
        data: { name: projectNameFromPath(folder), path: folder },
      });
      const assigned =
        activeWorkspace.id === DEFAULT_SIDEBAR_WORKSPACE_ID ||
        (await moveProject(project.id, activeWorkspace.id));
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      await assignColor(project);
      if (!assigned) {
        throw new Error(
          translateUi(
            "project.addAtPath.workspaceAssignmentFailed",
            "Created {{project}}. Could not assign it to {{workspace}}. Unassigned projects appear in {{defaultWorkspace}}.",
            {
              project: project.name,
              workspace: sidebarWorkspaceLabel(activeWorkspace, translateUi),
              defaultWorkspace: sidebarWorkspaceLabel(defaultWorkspace, translateUi),
            },
          ),
        );
      }
      return project;
    },
    [activeWorkspace, assignColor, createProject, defaultWorkspace, moveProject, queryClient],
  );
}
