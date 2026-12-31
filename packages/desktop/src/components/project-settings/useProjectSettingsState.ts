import { useCallback, useMemo } from "react";
import { toast } from "@/lib/toast";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetProjectSettingsQueryKey,
  useGetProjectSettings,
  useSetProjectSetting,
} from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { PROJECT_COLOR_SETTING_KEY } from "@/components/settings/ProjectColorField";
import { WORKTREE_SETUP_KEYS } from "@/components/settings/WorktreeSetupFields";
import { PREFERRED_MACHINE_KEY } from "@/lib/mesh/placement";
import { PROJECT_ICON_SETTING_KEY } from "@/lib/project-icon";

export const PROJECT_SETTING_KEYS = {
  ...WORKTREE_SETUP_KEYS,
  color: PROJECT_COLOR_SETTING_KEY,
  iconPath: PROJECT_ICON_SETTING_KEY,
  preferredMachine: PREFERRED_MACHINE_KEY,
} as const;

type ProjectSettingKey = (typeof PROJECT_SETTING_KEYS)[keyof typeof PROJECT_SETTING_KEYS];

export interface ProjectSettingsState {
  settings: ReturnType<typeof settingsArrayToMap>;
  save: (key: ProjectSettingKey, value: string) => void;
}

/** A project's settings while its dialog is open (settings or onboarding), and the autosave of one. */
export function useProjectSettingsState(projectId: number, open: boolean): ProjectSettingsState {
  const queryClient = useQueryClient();
  const { data: settingsArray } = useGetProjectSettings(projectId, { query: { enabled: open } });
  const settings = useMemo(() => settingsArrayToMap(settingsArray), [settingsArray]);
  // No "Saved" toast: the autosave fires on every pause in typing. The field
  // shows the saved value, and only a failure speaks.
  const { mutate } = useSetProjectSetting({
    mutation: {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: getGetProjectSettingsQueryKey(projectId) });
      },
      onError: (err: Error) => {
        toast.error(err.message, { scope: { projectId } });
      },
    },
  });
  const save = useCallback(
    (key: ProjectSettingKey, value: string): void => {
      mutate({ id: projectId, data: { key, value } });
    },
    [projectId, mutate],
  );
  return useMemo(() => ({ settings, save }), [settings, save]);
}
