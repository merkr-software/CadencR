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
import { DEFAULT_SIDEBAR_WORKSPACE_ID } from "@/lib/sidebar-workspaces";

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
 * color. The sidebar handles its own onboarding; the palette and `cadencr add`
 * go straight to the project.
 */
export function useAddProjectAtPath(): (folder: string) => Promise<Project> {
  const queryClient = useQueryClient();
  const { mutateAsync: createProject } = useCreateProject();
  const assignColor = useAssignProjectColor();
  const { activeWorkspace, moveProject } = useSidebarWorkspaces();
  const workspaceId = activeWorkspace.id;
  return useCallback(
    async (folder: string) => {
      const project = await createProject({
        data: { name: projectNameFromPath(folder), path: folder },
      });
      if (workspaceId !== DEFAULT_SIDEBAR_WORKSPACE_ID) {
        await moveProject(project.id, workspaceId);
      }
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      await assignColor(project);
      return project;
    },
    [assignColor, createProject, moveProject, queryClient, workspaceId],
  );
}
