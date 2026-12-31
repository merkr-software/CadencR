import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  type GitSuccessResponse,
  type ProjectWorktreeInfo,
  useListProjectWorktrees,
  useDeleteWorktree,
  useRemoveOrphanWorktree,
  getListProjectWorktreesQueryKey,
} from "@/api/generated";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { ErrorRow, LoadingRow } from "@/components/settings/SettingsStateRows";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  consentPast,
  NO_CONSENT,
  removalBlock,
  type RemovalBlock,
  type RemovalConsent,
} from "./worktree-removal";
import { WorktreeRow } from "./WorktreeRow";

function createMutationCallbacks(queryClient: QueryClient, projectId: number) {
  return {
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: getListProjectWorktreesQueryKey({ project_id: projectId }),
      });
    },
    onError: (error: unknown) => {
      toast.error(
        apiErrorMessage(
          error,
          translateUi("project.worktreeList.failedToRemoveWorktree", "Failed to remove worktree"),
        ),
        { scope: { projectId } },
      );
    },
  };
}

interface WorktreeGroup {
  id: string;
  title: string;
  worktrees: ProjectWorktreeInfo[];
}

/** By what their conversation became: the ones to clean up are not among the ones in use. */
function groupWorktrees(
  worktrees: readonly ProjectWorktreeInfo[],
  t: UiTranslator,
): WorktreeGroup[] {
  const linked = worktrees.filter((worktree) => worktree.feature_title);
  return [
    {
      id: "active",
      title: t("project.worktreeList.activeGroup", "Active conversations"),
      worktrees: linked.filter((worktree) => worktree.feature_status === "active"),
    },
    {
      id: "archived",
      title: t("project.worktreeList.archivedGroup", "Archived conversations"),
      worktrees: linked.filter((worktree) => worktree.feature_status !== "active"),
    },
    {
      id: "unlinked",
      title: t("project.worktreeList.unlinkedGroup", "No linked conversation"),
      worktrees: worktrees.filter((worktree) => !worktree.feature_title),
    },
  ].filter((group) => group.worktrees.length > 0);
}

/** Removal of a project's worktrees: the question, the attempts under way, the refusals. */
function useWorktreeRemoval(projectId: number) {
  const queryClient = useQueryClient();
  const mutationCallbacks = createMutationCallbacks(queryClient, projectId);
  const deleteWorktree = useDeleteWorktree({ mutation: mutationCallbacks });
  const removeOrphan = useRemoveOrphanWorktree({ mutation: mutationCallbacks });

  const [confirmPath, setConfirmPath] = useState<string | null>(null);
  const [deletingPaths, setDeletingPaths] = useState<Set<string>>(new Set());
  const [blocks, setBlocks] = useState<readonly RemovalBlock[]>([]);
  // One explanation open at a time; the other refused rows keep a warning that opens theirs.
  const [explainedPath, setExplainedPath] = useState<string | null>(null);
  function clearBlock(path: string): void {
    setBlocks((prev) => prev.filter((block) => block.path !== path));
    setExplainedPath((prev) => (prev === path ? null : prev));
  }
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function reportResult(path: string, result: GitSuccessResponse, consent: RemovalConsent): void {
    if (result.success) return;
    const block = removalBlock(path, result, consent);
    // Its row explains a refusal; once the list is closed, a toast has to.
    if (block && mounted.current) {
      setBlocks((prev) => [...prev.filter((other) => other.path !== path), block]);
      setExplainedPath((prev) => prev ?? path);
      return;
    }
    toast.error(
      result.error ??
        translateUi("project.worktreeList.failedToRemoveWorktree", "Failed to remove worktree"),
      { scope: { projectId } },
    );
  }

  function removeWorktree(wt: ProjectWorktreeInfo, consent: RemovalConsent): void {
    setDeletingPaths((prev) => new Set(prev).add(wt.path));
    // Promises, not the callbacks of `mutate()`: a second removal would drop those of the first.
    const removal = wt.feature_id
      ? deleteWorktree.mutateAsync({
          params: { project_id: projectId, feature_id: wt.feature_id, ...consent },
        })
      : removeOrphan.mutateAsync({
          data: { project_id: projectId, worktree_path: wt.path, ...consent },
        });
    void removal
      .then(
        (result) => reportResult(wt.path, result, consent),
        () => undefined, // The mutation's own `onError` already said it.
      )
      .finally(() =>
        setDeletingPaths((prev) => {
          const next = new Set(prev);
          next.delete(wt.path);
          return next;
        }),
      );
  }

  function handleDelete(wt: ProjectWorktreeInfo): void {
    if (confirmPath !== wt.path) {
      setConfirmPath(wt.path);
      return;
    }
    setConfirmPath(null);
    removeWorktree(wt, NO_CONSENT);
  }

  function forceDelete(wt: ProjectWorktreeInfo): void {
    const block = blocks.find(({ path }) => path === wt.path);
    if (!block) return;
    clearBlock(wt.path);
    removeWorktree(wt, consentPast(block));
  }

  return {
    confirmPath,
    deletingPaths,
    blocks,
    explainedPath,
    handleDelete,
    forceDelete,
    cancelConfirm: () => setConfirmPath(null),
    explainBlock: setExplainedPath,
    dismissBlock: clearBlock,
  };
}

/** A project's worktrees, grouped by what became of their conversation. */
export function WorktreeList({
  projectId,
  visible = true,
}: {
  projectId: number;
  /** Off while another page shows: a refusal waits for its row to be back. */
  visible?: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const { data: worktrees, isLoading, error } = useListProjectWorktrees({ project_id: projectId });
  const removal = useWorktreeRemoval(projectId);

  if (isLoading) {
    return <LoadingRow label={t("project.worktreeList.loadingWorktrees", "Loading worktrees…")} />;
  }
  const loadError = error ? (
    <ErrorRow
      label={t("project.worktreeList.loadFailed", "Could not load worktrees: {{error}}", {
        error: apiErrorMessage(error, t("common.unknownError", "Unknown error")),
      })}
    />
  ) : null;
  if (loadError && !worktrees) return loadError;
  if (!worktrees?.length) {
    return (
      <div className="rounded-xl border border-dashed border-border px-5 py-10 text-center">
        <p className="text-sm font-medium">
          {t("project.worktreeList.noWorktrees", "No worktrees")}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "project.worktreeList.emptyHint",
            "A conversation started in its own worktree adds it here.",
          )}
        </p>
      </div>
    );
  }

  return (
    <>
      {loadError}
      {groupWorktrees(worktrees, t).map((group) => (
        <SettingsGroup
          key={group.id}
          title={
            <>
              {group.title}{" "}
              <span className="ml-1 font-normal text-muted-foreground tabular-nums">
                {group.worktrees.length}
              </span>
            </>
          }
        >
          <ul className="@container divide-y divide-border">
            {group.worktrees.map((worktree) => (
              <WorktreeRow
                key={worktree.path}
                worktree={worktree}
                deleting={removal.deletingPaths.has(worktree.path)}
                confirming={removal.confirmPath === worktree.path}
                blocked={removal.blocks.find(({ path }) => path === worktree.path) ?? null}
                explaining={visible && removal.explainedPath === worktree.path}
                onDelete={removal.handleDelete}
                onCancelConfirm={removal.cancelConfirm}
                onForceDelete={removal.forceDelete}
                onExplain={removal.explainBlock}
                onDismiss={removal.dismissBlock}
              />
            ))}
          </ul>
        </SettingsGroup>
      ))}
    </>
  );
}
