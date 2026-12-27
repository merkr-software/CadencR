import { useCallback } from "react";
import {
  useGetProjectSettings,
  useListProjects,
  type Project,
  type ProjectSetting,
} from "@/api/generated";
import { DEFAULT_PROJECT_COLOR } from "@/lib/project-colors";
import { isRemoteRowId } from "@/lib/mesh/remote-row-ids";
import { useSidebarSample } from "@/lib/sidebar-sample-context";

/**
 * Returns the persisted color for a project (or the default if unset).
 *
 * The settings list is fetched once per project per session — `staleTime:
 * Infinity` keeps color dots from triggering a fresh GET on every project-tree
 * mount. Project settings writers invalidate the query, and so does the
 * settings watcher's `settings_event`.
 */
export function useProjectColor(projectId: number): string {
  const sample = useSidebarSample();
  const settings = useProjectSettingsList(projectId);
  if (sample) return sample.projectColors.get(projectId) ?? DEFAULT_PROJECT_COLOR;
  const colorSetting = settings?.find((s) => s.key === "color");
  // Reset stores an empty value.
  return colorSetting?.value || DEFAULT_PROJECT_COLOR;
}

/**
 * The project's settings list, shared by its color and icon. The display
 * options preview's sample projects, and projects only other machines have,
 * don't exist on this service: no fetch there.
 */
export function useProjectSettingsList(projectId: number): ProjectSetting[] | undefined {
  const sample = useSidebarSample();
  const { data } = useGetProjectSettings(projectId, {
    query: { staleTime: Infinity, enabled: sample === null && !isRemoteRowId(projectId) },
  });
  return data;
}

/**
 * A project's name, from the list the app already holds: a label is not worth a
 * request. `undefined` while it is not known, as for a project of another machine.
 */
export function useProjectName(projectId: number | null | undefined): string | undefined {
  const select = useCallback(
    (projects: Project[]) => projects.find(({ id }) => id === projectId)?.name,
    [projectId],
  );
  return useListProjects({ query: { enabled: false, select } }).data;
}
