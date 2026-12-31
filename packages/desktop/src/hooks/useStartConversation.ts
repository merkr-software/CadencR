import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toastError } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { useUiTranslation } from "@/lib/i18n/ui";
import { createProvisional } from "@/lib/provisional/queries";

export interface StartConversation {
  /** Opens a new conversation proposing the project. */
  start: (projectId: number) => void;
  isPending: boolean;
}

/**
 * Open a new conversation in a project: every "+", ⌘⇧N, the guides and an
 * empty home. It joins the project, and its list, with its first prompt; until
 * then the project can still change (`useProvisionalConversation`).
 */
export function useStartConversation(options?: {
  /** Called once the new conversation is opening, even if the caller is gone by then. */
  onStarted?: (featureId: number) => void;
}): StartConversation {
  const onStarted = options?.onStarted;
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useMutation({
    mutationFn: (projectId: number) => createProvisional(queryClient, { project_id: projectId }),
    onSuccess: ({ id, project_id: projectId }) => {
      navigateToConversation(navigate, projectId, id, { featureKnown: true });
      onStarted?.(id);
    },
    onError: (error, projectId) =>
      toastError(error, t("projects.conversation.createFailed", "Failed to create conversation"), {
        projectId,
      }),
  });
  const start = useCallback((projectId: number): void => mutate(projectId), [mutate]);
  return useMemo(() => ({ start, isPending }), [isPending, start]);
}
