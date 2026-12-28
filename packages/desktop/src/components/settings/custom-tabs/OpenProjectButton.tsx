import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Code2, Loader2 } from "lucide-react";
import { getListFeaturesQueryOptions, type Project } from "@/api/generated";
import { navigateToFeatureIdOrHome } from "@/components/project-feature-navigation";
import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/api-errors";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { isRestorableFeature } from "@/lib/saved-feature";

/** To the project a plugin is built in, on its latest conversation. */
export function OpenProjectButton({ project }: { project: Project }): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  const open = (): void => {
    setOpening(true);
    queryClient
      .fetchQuery(getListFeaturesQueryOptions({ project_id: project.id, include_archived: false }))
      .then((features) => {
        const latest = features.find(isRestorableFeature);
        navigateToFeatureIdOrHome(navigate, project.id, latest?.id);
      })
      .catch((error: unknown) =>
        toastError(
          error,
          translateUi("customPlugins.card.openError", "Could not open the plugin's project"),
        ),
      )
      .finally(() => setOpening(false));
  };
  return (
    <Button variant="outline" size="xs" className="gap-1.5" disabled={opening} onClick={open}>
      {opening ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : (
        <Code2 className="size-3.5" aria-hidden />
      )}
      {t("customTabs.customTabDetails.openProject", "Open project")}
    </Button>
  );
}
