import { useCallback, useMemo, useRef } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { getListProjectsQueryOptions, type Project } from "@/api/generated";
import { locationProjectId } from "@/hooks/useRouteFeatureIds";
import { useStartConversation } from "@/hooks/useStartConversation";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { readSavedFeature } from "@/lib/saved-feature";

/** The project on screen, else the last used here, else the first; undefined without any. */
export function proposedProject(
  projects: readonly Project[],
  shownProjectId: number | null,
  lastProjectId: number | undefined,
): Project | undefined {
  const find = (id: number | null | undefined): Project | undefined =>
    projects.find((project) => project.id === id);
  return find(shownProjectId) ?? find(lastProjectId) ?? projects[0];
}

/**
 * A new conversation from anywhere, with no project named. Without a project,
 * it goes to the home page, which offers to add one.
 */
export function useNewConversation(): { open: () => void; isPending: boolean } {
  const { t } = useUiTranslation();
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { start, isPending } = useStartConversation();
  // A key held down, or a second press before the first one shows.
  const busy = useRef(false);
  busy.current = isPending;
  const open = useCallback((): void => {
    if (busy.current) return;
    busy.current = true;
    queryClient.ensureQueryData(getListProjectsQueryOptions()).then(
      (projects) => {
        const shown = locationProjectId(router.state.location);
        const project = proposedProject(projects, shown, readSavedFeature()?.projectId);
        if (project) return start(project.id);
        busy.current = false;
        void navigate({ to: "/" });
      },
      (error: unknown) => {
        busy.current = false;
        toastError(error, t("projects.conversation.loadFailed", "Failed to load features"));
      },
    );
  }, [navigate, queryClient, router, start, t]);
  return useMemo(() => ({ open, isPending }), [isPending, open]);
}
