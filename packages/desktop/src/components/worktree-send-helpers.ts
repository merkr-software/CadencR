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
  getGetBranchQueryOptions,
  getGetFeatureSettingsQueryOptions,
  getGetGitStatusQueryKey,
  getListBranchesQueryKey,
  useCheckoutBranch,
  useSetFeatureSetting,
} from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import type { ProjectGit } from "@/hooks/useProjectGit";
import { apiErrorMessage, toastError } from "@/lib/api-errors";
import { hasPendingWorktreeChoice } from "@/lib/default-worktree-mode";
import type { ResolvedWorktreeChoice } from "@/lib/worktree-mode";

type SetFeatureSetting = ReturnType<typeof useSetFeatureSetting>["mutateAsync"];

/** The folder choice in the composer already explains this interruption. */
export class FolderChoiceRequiredError extends Error {
  constructor() {
    super(translateUi("workspace.git.status.worktreeUnavailable", "Worktree unavailable"));
  }
}

/** Never infer "project folder" while detection is pending or failed. */
export function requirePromptPlacement(
  git: ProjectGit,
  firstPrompt: boolean,
  needsFolderChoice: boolean,
): void {
  if (needsFolderChoice) throw new FolderChoiceRequiredError();
  if (!firstPrompt || git.hasGit !== undefined) return;
  const error =
    git.error ??
    new Error(translateUi("schedules.launch.loadingBranchOptions", "Loading branch options"));
  toastError(
    error,
    translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
  );
  throw error;
}

/** Retire an unfinished choice only on send. Otherwise the service retries
 * provisioning before it delivers the prompt. */
export async function skipPendingWorktree(params: {
  featureId: number;
  projectId: number;
  queryClient: QueryClient;
  setFeatureSetting: SetFeatureSetting;
}): Promise<void> {
  const { featureId, projectId, queryClient, setFeatureSetting } = params;
  const options = getGetFeatureSettingsQueryOptions(featureId);
  const cached = queryClient.getQueryState(options.queryKey);
  // A restored cache can be stale in either direction. Join a running refresh
  // and verify a pending choice before replacing it, even if it looks fresh.
  if (
    cached?.status === "success" &&
    cached.fetchStatus === "idle" &&
    !cached.isInvalidated &&
    !hasPendingWorktreeChoice(settingsArrayToMap(cached.data))
  ) {
    return;
  }
  const settings = await queryClient.fetchQuery({ ...options, staleTime: 0 });
  if (!hasPendingWorktreeChoice(settingsArrayToMap(settings))) return;

  // Git can return while the user is drafting. Preserve the requested worktree.
  const git = await queryClient.fetchQuery({
    ...getGetBranchQueryOptions({ project_id: projectId }),
    staleTime: 0,
  });
  if (git.has_git !== false) {
    if (!git.branch) throw new FolderChoiceRequiredError();
    return;
  }
  const data = { key: "worktree_mode", value: "skip" };
  await setFeatureSetting({ id: featureId, data });
  queryClient.setQueryData(options.queryKey, (previous) =>
    previous?.map((setting) => (setting.key === data.key ? data : setting)),
  );
}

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
export async function checkoutSelectedBranch(params: {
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
export async function saveWorktreeChoice(params: {
  choice: Extract<ResolvedWorktreeChoice, { backendMode: "reuse" }>;
  featureId: number;
  setFeatureSetting: SetFeatureSetting;
}): Promise<void> {
  const { choice, featureId, setFeatureSetting } = params;
  try {
    await setFeatureSetting({
      id: featureId,
      data: { key: "worktree_reuse_branch", value: choice.reuseBranch },
    });
    await setFeatureSetting({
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
