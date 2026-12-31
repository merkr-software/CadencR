import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useMemo, useRef, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { useGetChangedFiles, type ChangedFile } from "@/api/generated";
import { findStalePendingCommentIds } from "@/lib/diff-comment-validity";
import {
  apiErrorCode,
  apiErrorMessage,
  WORKTREE_UNAVAILABLE,
  worktreeUnavailableMessage,
} from "@/lib/api-errors";
import {
  selectGitCheckoutPending,
  selectGitWorktreeError,
  useGitStatusStore,
} from "@/stores/useGitStatusStore";
import { useCommentActions, useViewedFiles } from "./useDiffReviewQueries";

// Module-scoped dedupe state for the auto-invalidation effect below. Multiple
// `DiffViewer`s can mount simultaneously; using
// hook-local refs would let each instance fire its own delete + toast for the
// same stale batch. A shared set + per-feature last-batch key collapses both.
const inFlightStaleDeleteIds = new Set<number>();
const lastToastedStaleBatchKeys = new Map<number, string>();

/**
 * Diff endpoint mode values. `"uncommitted"` is the new Git-tab segmented
 * control's working-tree alias (backed by the same `worktree` codepath on the
 * server, including untracked-as-new-file synthesis); `"worktree"` remains the
 * legacy value still passed by other call sites; `"branch"` is the
 * commits-vs-target-branch view.
 */
export type DiffMode = "worktree" | "branch" | "uncommitted";

export function changedFilesErrorMessage(
  isError: boolean,
  error: unknown,
  t: UiTranslator = translateUi,
): string | null {
  return isError
    ? apiErrorMessage(
        error,
        t("workspace.git.useDiffData.failedToLoadChangedFiles", "Failed to load changed files"),
        t,
      )
    : null;
}

const NO_FILES: ChangedFile[] = [];

/** Rows that stand for a whole untracked folder have no diff, no index action. */
function splitFoldedFolders(rows: ChangedFile[] | undefined): {
  changedFiles: ChangedFile[];
  foldedFolders: ChangedFile[];
} {
  if (!rows?.some((row) => row.folded_files != null)) {
    return { changedFiles: rows ?? NO_FILES, foldedFolders: NO_FILES };
  }
  return {
    changedFiles: rows.filter((row) => row.folded_files == null),
    foldedFolders: rows.filter((row) => row.folded_files != null),
  };
}

function useChangedFiles(
  featureId: number,
  mode: DiffMode,
  targetBranch: string | undefined,
  selectedCommit: string | null,
  checkoutError: string | undefined,
  checkingCheckout: boolean,
) {
  const { t } = useUiTranslation();
  const diffParamsReady = mode !== "branch" || !!targetBranch || !!selectedCommit;
  const query = useGetChangedFiles(
    {
      feature_id: featureId,
      mode: mode === "uncommitted" ? "worktree" : mode,
      target_branch: targetBranch,
      commit_sha: selectedCommit ?? undefined,
    },
    { query: { enabled: diffParamsReady && !checkoutError && !checkingCheckout } },
  );
  const unavailable = checkoutError || apiErrorCode(query.error) === WORKTREE_UNAVAILABLE;
  const data = unavailable || checkingCheckout ? undefined : query.data;
  const { changedFiles, foldedFolders } = useMemo(() => splitFoldedFolders(data), [data]);
  const fileNames = useMemo(() => changedFiles.map((file) => file.file), [changedFiles]);
  const errorMessage = checkoutError
    ? worktreeUnavailableMessage(t)
    : changedFilesErrorMessage(query.isError, query.error, t);
  const isLoading = !unavailable && (checkingCheckout || query.isLoading || !diffParamsReady);
  return useMemo(
    () => ({ changedFiles, foldedFolders, fileNames, errorMessage, isLoading }),
    [changedFiles, errorMessage, fileNames, foldedFolders, isLoading],
  );
}

/**
 * A pending comment whose file is missing from `blobShas`, or whose SHA
 * differs, gets deleted. So the map must come from a successful response
 * (never the empty map shown while loading or after an error) that is at
 * least as recent as the comment list: a cached map older than a comment
 * stamped by another client would retire it.
 */
function staleCommentCheckReady(
  blobShasUpdatedAt: number | null,
  commentsUpdatedAt: number | null,
): boolean {
  return (
    blobShasUpdatedAt !== null &&
    commentsUpdatedAt !== null &&
    blobShasUpdatedAt >= commentsUpdatedAt
  );
}

interface StaleCommentInputs {
  comments: ReturnType<typeof useCommentActions>["actions"]["comments"];
  blobShas: Record<string, string>;
  /** Folders whose files have no entry in `blobShas` though they exist. */
  unhashedFolders: readonly string[];
  /** See {@link staleCommentCheckReady}. */
  ready: boolean;
}

function useStaleCommentInvalidation(
  featureId: number,
  { comments, blobShas, unhashedFolders, ready }: StaleCommentInputs,
  deleteComment: ReturnType<typeof useCommentActions>["actions"]["deleteComment"],
): void {
  const deleteCommentMutate = deleteComment.mutate;
  useEffect(() => {
    const git = useGitStatusStore.getState();
    if (
      !ready ||
      comments.length === 0 ||
      selectGitCheckoutPending(featureId)(git) ||
      selectGitWorktreeError(featureId)(git)
    )
      return;
    const staleIds = findStalePendingCommentIds(comments, blobShas, unhashedFolders).filter(
      (id) => !inFlightStaleDeleteIds.has(id),
    );
    if (staleIds.length === 0) return;
    const batchKey = [...staleIds].sort((a, b) => a - b).join(",");
    if (lastToastedStaleBatchKeys.get(featureId) !== batchKey) {
      lastToastedStaleBatchKeys.set(featureId, batchKey);
      toast.info(
        translateUi(
          "workspace.git.useDiffData.removedStaleComments",
          "Removed {{count, number}} comments on changed files",
          {
            count: staleIds.length,
            defaultValue_one: "Removed {{count, number}} comment on changed files",
          },
        ),
        { scope: { featureId } },
      );
    }
    for (const id of staleIds) {
      inFlightStaleDeleteIds.add(id);
      deleteCommentMutate(
        { id },
        {
          onSettled: () => inFlightStaleDeleteIds.delete(id),
          onError: (error: unknown) => {
            const message = apiErrorMessage(
              error,
              translateUi("workspace.git.useDiffData.unknownError", "Unknown error"),
            );
            toast.error(
              translateUi(
                "workspace.git.useDiffData.failedToRemoveStaleCommentError",
                "Failed to remove stale comment: {{error}}",
                { error: message },
              ),
              { scope: { featureId } },
            );
          },
        },
      );
    }
  }, [blobShas, comments, deleteCommentMutate, featureId, ready, unhashedFolders]);
}

export function useDiffData(
  featureId: number,
  mode: DiffMode,
  targetBranch?: string,
  /**
   * Controlled commit selection. When set, the diff query targets that single
   * commit (`commit_sha`); the Git-tab Graph view drives this when a commit is
   * opened. Left `undefined`/`null`, the diff shows the working-tree / branch
   * comparison for `mode`.
   */
  commitSha?: string | null,
) {
  const queryClient = useQueryClient();
  const selectedCommit = commitSha ?? null;
  const checkoutError = useGitStatusStore(selectGitWorktreeError(featureId));
  const checkingCheckout = useGitStatusStore(selectGitCheckoutPending(featureId));
  const changed = useChangedFiles(
    featureId,
    mode,
    targetBranch,
    selectedCommit,
    checkoutError,
    checkingCheckout,
  );
  const { viewed, blobShasUpdatedAt, commentChecksNotice } = useViewedFiles(
    featureId,
    queryClient,
    !checkoutError && !checkingCheckout,
  );
  const { actions: commentActions, commentsUpdatedAt } = useCommentActions(featureId, queryClient);
  useStaleCommentInvalidation(
    featureId,
    {
      comments: commentActions.comments,
      blobShas: viewed.blobShas,
      unhashedFolders: viewed.unhashedFolders,
      ready: staleCommentCheckReady(blobShasUpdatedAt, commentsUpdatedAt),
    },
    commentActions.deleteComment,
  );
  const hasInitializedCollapse = useRef(false);
  return useMemo(
    () => ({
      isLoading: changed.isLoading,
      errorMessage: changed.errorMessage,
      changedFiles: changed.changedFiles,
      foldedFolders: changed.foldedFolders,
      fileNames: changed.fileNames,
      selectedCommit,
      blobShas: viewed.blobShas,
      viewedFilesSet: viewed.viewedFilesSet,
      markViewed: viewed.markViewed,
      unmarkViewed: viewed.unmarkViewed,
      createComment: commentActions.createComment,
      updateComment: commentActions.updateComment,
      deleteComment: commentActions.deleteComment,
      comments: commentActions.comments,
      commentChecksNotice,
      hasInitializedCollapse,
    }),
    [changed, commentActions, commentChecksNotice, selectedCommit, viewed],
  );
}
