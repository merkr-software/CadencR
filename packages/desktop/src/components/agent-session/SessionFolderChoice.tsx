import { useQueryClient } from "@tanstack/react-query";
import { useContext, type ReactElement } from "react";
import { getGetFeatureSettingsQueryKey, useSetFeatureSetting } from "@/api/generated";
import { ProjectFolderChoice } from "@/components/ProjectGitNotice";
import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";

export function SessionFolderChoice({ featureId }: { featureId: number }): ReactElement | null {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const git = useContext(WorkspaceGitContext);
  const setting = useSetFeatureSetting({
    mutation: {
      onSuccess: () =>
        client.invalidateQueries({ queryKey: getGetFeatureSettingsQueryKey(featureId) }),
      onError: (error) =>
        toastError(error, t("settings.general.json.saveError", "Failed to save settings"), {
          featureId,
        }),
    },
  });
  return (
    git && (
      <ProjectFolderChoice
        git={git}
        pending={setting.isPending}
        onChoose={() =>
          setting.mutate({ id: featureId, data: { key: "worktree_mode", value: "skip" } })
        }
      />
    )
  );
}
