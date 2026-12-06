import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  getGetWorkspaceSettingQueryKey,
  useMergeFeatureBranch,
  type MergeResult,
} from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import { GIT_MERGE_MODE_KEY, gitMergeModeFlag, type GitMergeMode } from "@/lib/git-merge-mode";
import { mergeOutput } from "@/stores/gitRunOutputStores";
import { formatMergeError, formatMergeErrorText } from "./mergeErrors";
import {
  useGitOutputSubmission,
  type GitOutputSubmissionController,
  type GitOutputSubmissionCopy,
  type GitOutputSubmissionResult,
} from "./useGitOutputSubmission";

export interface MergeSubmissionArgs {
  mode: GitMergeMode;
  saveAsDefault: boolean;
}

export interface MergeSubmissionController extends GitOutputSubmissionController<MergeSubmissionArgs> {
  /**
   * The mode picked in the dialog, `null` until the user overrides the saved
   * default. Owned here rather than in the dialog, which unmounts whenever
   * the merge is backgrounded: a local copy would offer a retry with
   * another mode than the run that failed.
   */
  mode: GitMergeMode | null;
  setMode: (mode: GitMergeMode) => void;
  saveAsDefault: boolean;
  setSaveAsDefault: (save: boolean) => void;
  /** Paths the latest failed merge conflicted on, listed under its output. */
  conflictFiles: string[] | null;
}

function mergedTitle(mode: GitMergeMode): string {
  return translateUi("workspace.git.mergeDialog.mergedWithFlag", "Merged with {{flag}}", {
    flag: gitMergeModeFlag(mode),
  });
}

function submissionCopy({ mode }: MergeSubmissionArgs): GitOutputSubmissionCopy {
  return {
    failure: translateUi("workspace.git.useMergeSubmission.mergeFailed", "Merge failed"),
    failureHint: translateUi(
      "workspace.git.useMergeSubmission.openTheMergeOutput",
      "Open the merge output to inspect the error.",
    ),
    success: mergedTitle(mode),
    backgroundSuccess: translateUi(
      "workspace.git.useMergeSubmission.backgroundMergeCompleted",
      "Background merge completed",
    ),
  };
}

export function useMergeSubmission({
  featureId,
  open,
  onOpenChange,
}: {
  featureId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): MergeSubmissionController {
  const merge = useMergeFeatureBranch();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<GitMergeMode | null>(null);
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [conflictFiles, setConflictFiles] = useState<string[] | null>(null);

  const run = useCallback(
    async (args: MergeSubmissionArgs): Promise<GitOutputSubmissionResult> => {
      let result: MergeResult;
      try {
        result = await merge.mutateAsync({
          data: { feature_id: featureId, mode: args.mode, save_as_default: args.saveAsDefault },
        });
      } catch (error) {
        return { success: false, error: formatMergeError(error) };
      }
      if (!result.success) {
        const files = result.conflict_files ?? [];
        setConflictFiles(files.length > 0 ? files : null);
        return { success: false, error: formatMergeErrorText(result.error) };
      }
      if (args.saveAsDefault) {
        void queryClient.invalidateQueries({
          queryKey: getGetWorkspaceSettingQueryKey(GIT_MERGE_MODE_KEY),
        });
      }
      // Committed, but its cleanup (switching the target worktree back to
      // its original branch) did not finish.
      return {
        success: true,
        notice: result.warning
          ? { title: mergedTitle(args.mode), description: result.warning }
          : null,
      };
    },
    [featureId, merge, queryClient],
  );
  const onStart = useCallback(() => setConflictFiles(null), []);
  // A finished merge starts over from the saved default.
  const onSuccess = useCallback(() => {
    setMode(null);
    setSaveAsDefault(false);
  }, []);

  const controller = useGitOutputSubmission<MergeSubmissionArgs>({
    featureId,
    open,
    onOpenChange,
    useStore: mergeOutput.useStore,
    selectStatus: mergeOutput.selectStatus,
    isPending: merge.isPending,
    run,
    copy: submissionCopy,
    onStart,
    onSuccess,
  });

  // Closing the dialog discards a failure (`useGitOutputSubmission`), so its
  // conflicts go with it: a later failure must not show them as its own.
  const { onDialogOpenChange: openChange } = controller;
  const onDialogOpenChange = useCallback(
    (nextOpen: boolean): void => {
      if (!nextOpen) setConflictFiles(null);
      openChange(nextOpen);
    },
    [openChange],
  );

  return useMemo(
    () => ({
      ...controller,
      onDialogOpenChange,
      mode,
      setMode,
      saveAsDefault,
      setSaveAsDefault,
      conflictFiles,
    }),
    [conflictFiles, controller, mode, onDialogOpenChange, saveAsDefault],
  );
}
