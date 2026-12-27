import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { usePluginBundleWorkspace, usePluginTabWorkspace } from "@/api/generated";
import { navigateToFeatureIdOrHome } from "@/components/project-feature-navigation";
import { toastError } from "@/lib/api-errors";
import { refreshCustomTabLists } from "./refresh-lists";

type NavigateFn = ReturnType<typeof useNavigate>;

/** The project and conversation a tab or a plugin is built in. */
export interface AuthoringWorkspace {
  project_id: number;
  feature_id: number;
}

/**
 * Go to the conversation a tab or a plugin is authored in. The project may have
 * just been created, so the sidebar's lists and the summaries
 * (`authoring_project_id`) are refreshed too — a failed refresh is reported, the
 * navigation still happens.
 */
export function goToCustomTabWorkspace(
  navigate: NavigateFn,
  queryClient: QueryClient,
  workspace: AuthoringWorkspace,
): void {
  navigateToFeatureIdOrHome(navigate, workspace.project_id, workspace.feature_id);
  void refreshCustomTabLists(queryClient).catch((error: unknown) => {
    toastError(
      error,
      translateUi(
        "customTabs.project.refreshError",
        "Opened the project, but the project list could not be refreshed",
      ),
    );
  });
}

export interface OpenAuthoringProject {
  /** Resolve (creating it when missing) the authoring project and go there. */
  open: (id: string, action?: "open" | "setup") => void;
  /** Whose project is being resolved, so only its own control waits. */
  openingId: string | null;
}

/**
 * "Open project" and "Retry setup" are the same request: the workspace
 * endpoints are idempotent and recreate whatever part of the project is missing.
 */
function useOpenAuthoringProject(
  resolve: (id: string) => Promise<AuthoringWorkspace>,
  errorMessage: (action: "open" | "setup") => string,
): OpenAuthoringProject {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [openingId, setOpeningId] = useState<string | null>(null);

  const open = useCallback(
    (id: string, action: "open" | "setup" = "open"): void => {
      setOpeningId(id);
      resolve(id)
        .then((workspace) => goToCustomTabWorkspace(navigate, queryClient, workspace))
        .catch((error: unknown) => toastError(error, errorMessage(action)))
        .finally(() => setOpeningId(null));
    },
    [errorMessage, navigate, queryClient, resolve],
  );

  return useMemo(() => ({ open, openingId }), [open, openingId]);
}

export function useOpenCustomTabProject(): OpenAuthoringProject {
  const { mutateAsync } = usePluginTabWorkspace();
  const resolve = useCallback((id: string) => mutateAsync({ id }), [mutateAsync]);
  return useOpenAuthoringProject(resolve, tabProjectError);
}

/** The same for a plugin of several parts: one project for all of them. */
export function useOpenPluginBundleProject(): OpenAuthoringProject {
  const { mutateAsync } = usePluginBundleWorkspace();
  const resolve = useCallback((id: string) => mutateAsync({ id }), [mutateAsync]);
  return useOpenAuthoringProject(resolve, bundleProjectError);
}

function tabProjectError(action: "open" | "setup"): string {
  return action === "setup"
    ? translateUi(
        "customTabs.customTabDetails.setupError",
        "Could not set up the custom tab's project",
      )
    : translateUi("customTabs.project.openError", "Could not open the custom tab's project");
}

function bundleProjectError(action: "open" | "setup"): string {
  return action === "setup"
    ? translateUi("customPlugins.card.setupError", "Could not set up the plugin's project")
    : translateUi("customPlugins.card.openError", "Could not open the plugin's project");
}
