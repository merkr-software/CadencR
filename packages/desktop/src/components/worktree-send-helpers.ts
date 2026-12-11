import { translateUi } from "@/lib/i18n/ui";
/**
 * First-prompt worktree side effects for the agent send handler: switching the
 * project repo to a picked branch ("On branch"), and persisting the feature
 * settings the backend's `ensure_worktree` reads to reuse a branch (a new
 * worktree's choice travels with the prompt instead).
 * Extracted from `WebSocketSessionFeatureBlockTabs` to keep that file small.
 */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  getGetBranchQueryKey,
  getGetGitStatusQueryKey,
  getListBranchesQueryKey,
  useCheckoutBranch,
  useSetFeatureSetting,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { firstPromptBranchSetupFor, type ResolvedWorktreeChoice } from "@/lib/worktree-mode";
import type { FirstPromptBranchSetup } from "@/lib/ws-envelope";

/** Invalidate the branch list + git status after the project repo's HEAD moves
 *  (checkout / new branch), so the UI reflects the new branch. */
function invalidateAfterBranchMove(
  queryClient: QueryClient,
  projectId: number,
  featureId: number,
): void {
  queryClient.invalidateQueries({ queryKey: getGetBranchQueryKey({ project_id: projectId }) });
  queryClient.invalidateQueries({ queryKey: getListBranchesQueryKey({ project_id: projectId }) });
  queryClient.invalidateQueries({ queryKey: getGetGitStatusQueryKey({ feature_id: featureId }) });
}

/**
 * `git checkout` the picked branch in the project repo, refreshing the
 * branch/status queries. Returns false (and toasts) when checkout fails.
 */
async function checkoutSelectedBranch(params: {
  branch: string;
  projectId: number;
  featureId: number;
  queryClient: QueryClient;
  checkoutMutateAsync: ReturnType<typeof useCheckoutBranch>["mutateAsync"];
}): Promise<boolean> {
  const { branch, projectId, featureId, queryClient, checkoutMutateAsync } = params;
  try {
    await checkoutMutateAsync({ data: { project_id: projectId, feature_id: featureId, branch } });
    invalidateAfterBranchMove(queryClient, projectId, featureId);
    return true;
  } catch (err) {
    toast.error(
      apiErrorMessage(
        err,
        translateUi("conversation.worktreeSendHelpers.gitCheckoutFailed", "git checkout failed"),
      ),
    );
    return false;
  }
}

/** Persist the feature settings for an existing branch's worktree (`reuse`).
 *  Throws (after toasting) on failure so the caller can abort the send. */
async function saveWorktreeChoice(params: {
  choice: Extract<ResolvedWorktreeChoice, { backendMode: "reuse" }>;
  featureId: number;
  setFeatureSetting: ReturnType<typeof useSetFeatureSetting>;
}): Promise<void> {
  const { choice, featureId, setFeatureSetting } = params;
  try {
    await setFeatureSetting.mutateAsync({
      id: featureId,
      data: { key: "worktree_reuse_branch", value: choice.reuseBranch },
    });
    await setFeatureSetting.mutateAsync({
      id: featureId,
      data: { key: "worktree_mode", value: choice.backendMode },
    });
  } catch (err) {
    const message = apiErrorMessage(
      err,
      translateUi("conversation.worktreeSendHelpers.unknownError", "Unknown error"),
    );
    toast.error(
      translateUi(
        "conversation.worktree-send-helpers.couldNotSaveWorktreeSettings",
        "Could not save worktree settings: {{message}}",
        { message },
      ),
    );
    throw err;
  }
}

/**
 * First-prompt branch provisioning, done by the backend: a new worktree's
 * branch starts provisional and takes the feature's name once auto-named; a
 * "From branch" fork waits for that name. `undefined` = no setup; `null` = the
 * checkout failed (toasted) and the send stops.
 */
export async function firstPromptBranchSetup(params: {
  choice: ResolvedWorktreeChoice;
  projectId: number;
  featureId: number;
  queryClient: QueryClient;
  checkoutMutateAsync: ReturnType<typeof useCheckoutBranch>["mutateAsync"];
  setFeatureSetting: ReturnType<typeof useSetFeatureSetting>;
}): Promise<FirstPromptBranchSetup | undefined | null> {
  const { choice, featureId, setFeatureSetting } = params;
  switch (choice.backendMode) {
    case "skip": {
      // "On branch": run in the project folder, switching to the picked
      // branch first when it differs from the current one.
      if (choice.checkout == null) return undefined;
      const ok = await checkoutSelectedBranch({ ...params, branch: choice.checkout });
      return ok ? undefined : null;
    }
    case "project_branch":
    // "From branch": the backend forks a project-path branch named after
    // the feature once it has auto-named — no worktree, no pre-send git op.
    case "new":
      // The prompt carries the choice: the service records it before
      // provisioning, with no settings round trip ahead of the send.
      return firstPromptBranchSetupFor(choice);
    case "reuse":
      // Reusing a branch persists its settings before send (the service
      // validates the branch) so `ensure_worktree` reads them. A failure
      // throws + aborts.
      await saveWorktreeChoice({ choice, featureId, setFeatureSetting });
      return firstPromptBranchSetupFor(choice);
  }
}
