import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  FeatureStatus,
  getGetFeatureQueryKey,
  useChangeFeatureProject,
  useGetFeature,
  type Feature,
} from "@/api/generated";
import { useWorkspaceActivity, whileActive } from "@/components/workspace-pool/workspace-activity";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { keepWhileShown } from "@/lib/provisional/leave";
import { lookupDraft, refreshAfterProjectChange } from "@/lib/provisional/queries";
import { composerKeyFor, useComposerContextStore } from "@/stores/composer-context-store";
import { lookupFeature } from "@/stores/session-status-handlers";

/**
 * Whether a conversation joined its project. `provisional`: its first prompt
 * was not sent, its project can change, and nothing but its composer works.
 * `unknown`: its record is being read, and nothing here vouches for it yet.
 */
export type ConversationStage = "provisional" | "started" | "unknown";

const statusOf = (feature: Feature): FeatureStatus => feature.status;

export function useConversationStage(featureId: number): ConversationStage {
  const queryClient = useQueryClient();
  const { data: status, isError } = useGetFeature(featureId, { query: { select: statusOf } });
  if (status) return status === FeatureStatus.provisional ? "provisional" : "started";
  // A list never holds a provisional conversation. Without an answer, the
  // screen works as it always did and its own requests say what is wrong.
  if (isError || lookupFeature(featureId)) return "started";
  return lookupDraft(queryClient, featureId) ? "provisional" : "unknown";
}

/**
 * The conversation on screen once it is in its project, null before: what acts
 * in a project's folder has none to act in. Reads what its screen loaded.
 */
export function useStartedFeatureId(featureId: number | null): number | null {
  const { data: status } = useGetFeature(featureId ?? 0, {
    query: { select: statusOf, enabled: false },
  });
  return status === FeatureStatus.provisional ? null : featureId;
}

/** What a conversation not started yet offers its composer. */
export interface ProvisionalConversation {
  projectId: number;
  /** Another project was picked and this screen does not show it yet: nothing is sent meanwhile. */
  isChanging: boolean;
  /** Its project changed since this screen opened: the draft may name what only the previous one has. */
  hasMoved: boolean;
  /** A pane of the agents page: scrolled away is not left. */
  isPane: boolean;
  changeProject: (projectId: number) => void;
}

const ProvisionalConversationContext = createContext<ProvisionalConversation | null>(null);

export const ProvisionalConversationProvider = ProvisionalConversationContext.Provider;

/** Null once the first prompt attached the conversation to its project. */
export function useProvisional(): ProvisionalConversation | null {
  return useContext(ProvisionalConversationContext);
}

const projectOf = (feature: Feature): number => feature.project_id;

/** The stage of the conversation on this screen, and its change of project while it has none for good. */
export function useProvisionalConversation(
  featureId: number,
  projectId: number,
  isPane: boolean,
): { stage: ConversationStage; provisional: ProvisionalConversation | null } {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const stage = useConversationStage(featureId);
  const activity = useWorkspaceActivity();
  useEffect(() => whileActive(activity, () => keepWhileShown(featureId)), [activity, featureId]);
  const { data: recorded } = useGetFeature(featureId, { query: { select: projectOf } });
  const { mutate, isPending } = useChangeFeatureProject({
    mutation: {
      onSuccess: () => {
        // The context gathered so far belongs to the project it was gathered in.
        useComposerContextStore.getState().bindToProject(composerKeyFor(featureId), projectId);
        return refreshAfterProjectChange(queryClient, featureId);
      },
      onError: (error) => {
        toastError(
          error,
          t("conversation.newConversation.changeFailed", "Couldn't change the project"),
          { projectId, featureId },
        );
        // Sent from another device, or in another project already: show what is.
        void queryClient.invalidateQueries({ queryKey: getGetFeatureQueryKey(featureId) });
      },
    },
  });
  const changeProject = useCallback(
    (next: number): void => {
      if (next !== projectId) mutate({ id: featureId, data: { project_id: next } });
    },
    [featureId, mutate, projectId],
  );
  const hasMoved = useHasMoved(projectId);
  const isChanging = isPending || (recorded !== undefined && recorded !== projectId);
  return useMemo(
    () => ({
      stage,
      provisional:
        stage === "provisional" ? { projectId, isChanging, hasMoved, isPane, changeProject } : null,
    }),
    [changeProject, hasMoved, isChanging, isPane, projectId, stage],
  );
}

/** Whether `projectId` took another value since this mounted, here or on another device. */
function useHasMoved(projectId: number): boolean {
  const [seen, setSeen] = useState({ projectId, hasMoved: false });
  if (seen.projectId !== projectId) setSeen({ projectId, hasMoved: true });
  return seen.hasMoved || seen.projectId !== projectId;
}
