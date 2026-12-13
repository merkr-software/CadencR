import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Trash2, GitBranch, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  type GitSuccessResponse,
  type ProjectWorktreeInfo,
  useListProjectWorktrees,
  useDeleteWorktree,
  useRemoveOrphanWorktree,
  getListProjectWorktreesQueryKey,
} from "@/api/generated";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { apiErrorMessage } from "@/lib/api-errors";
import { DESTROY_SCRIPT_FAILED, DIRTY_WORKTREE } from "@/lib/archive-cleanup-report";

type Worktree = ProjectWorktreeInfo;

/** What the user agreed to lose: changes, and the cleanup of failed destroy commands. */
interface RemovalConsent {
  force: boolean;
  skip_destroy_commands: boolean;
}

const NO_CONSENT: RemovalConsent = { force: false, skip_destroy_commands: false };

/** Why the service kept a worktree the user asked to remove; both can be forced. */
interface RemovalBlock {
  path: string;
  reason: typeof DIRTY_WORKTREE | typeof DESTROY_SCRIPT_FAILED;
  error: string | null;
  /** What the blocked attempt already had. */
  consent: RemovalConsent;
}

function removalBlock(
  path: string,
  result: GitSuccessResponse,
  consent: RemovalConsent,
): RemovalBlock | null {
  const reason = result.blocked_reason;
  if (reason !== DIRTY_WORKTREE && reason !== DESTROY_SCRIPT_FAILED) return null;
  return { path, reason, error: result.error ?? null, consent };
}

/** The attempt after `block`, past only the refusal the user just confirmed. */
function consentPast(block: RemovalBlock): RemovalConsent {
  return block.reason === DESTROY_SCRIPT_FAILED
    ? { ...block.consent, skip_destroy_commands: true }
    : { ...block.consent, force: true };
}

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
      );
    },
  };
}

interface WorktreeRowProps {
  worktree: Worktree;
  deleting: boolean;
  confirming: boolean;
  blocked: RemovalBlock | null;
  onDelete: (worktree: Worktree) => void;
  onForceDelete: (worktree: Worktree) => void;
  onBlockedChange: (blocked: boolean) => void;
}

function WorktreeRow({
  worktree,
  deleting,
  confirming,
  blocked,
  onDelete,
  onForceDelete,
  onBlockedChange,
}: WorktreeRowProps) {
  const { t } = useUiTranslation();
  return (
    <div className="flex items-center gap-2 rounded-md border px-2.5 py-1.5">
      <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{worktree.branch}</div>
        <div className="truncate text-[11px] font-mono text-muted-foreground/70">
          {worktree.path}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {worktree.feature_title ? (
            <span>
              {worktree.feature_title}
              <Badge
                variant="outline"
                className={`ml-2 px-1 py-0 text-[10px] ${
                  worktree.feature_status === "active"
                    ? "border-[var(--acc-green)]/40 text-[var(--acc-green)]"
                    : "border-amber-500/45 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                }`}
              >
                {worktree.feature_status === "active"
                  ? t("project.worktreeList.activeFeature", "Active feature")
                  : t("project.worktreeList.archivedFeature", "Archived feature")}
              </Badge>
            </span>
          ) : (
            <span className="italic">
              {t("project.worktreeList.noLinkedFeature", "No linked feature")}
            </span>
          )}
        </div>
      </div>
      {deleting ? (
        <div className="flex h-6 w-6 shrink-0 items-center justify-center">
          <span className="size-3 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
        </div>
      ) : (
        <Popover open={blocked != null} onOpenChange={onBlockedChange}>
          <PopoverTrigger asChild>
            <Button
              variant={confirming ? "destructive" : "ghost"}
              size="icon"
              className="h-6 w-6 shrink-0"
              onClick={() => onDelete(worktree)}
              title={
                confirming
                  ? t("project.worktreeList.clickAgainToConfirm", "Click again to confirm")
                  : t("project.worktreeList.removeWorktree", "Remove worktree")
              }
            >
              {blocked ? <AlertTriangle className="size-3" /> : <Trash2 className="size-3" />}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 space-y-3 text-xs">
            {blocked?.reason === DESTROY_SCRIPT_FAILED ? (
              <DestroyScriptFailedNotice error={blocked.error} />
            ) : (
              <DirtyWorktreeNotice />
            )}
            <Button variant="destructive" size="sm" onClick={() => onForceDelete(worktree)}>
              {t("project.worktreeList.forceRemoveWorktree", "Force remove worktree")}
            </Button>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

function DirtyWorktreeNotice() {
  const { t } = useUiTranslation();
  return (
    <>
      <div className="font-medium text-foreground">
        {t("project.worktreeList.worktreeHasLocalChanges", "Worktree has local changes")}
      </div>
      <p className="text-muted-foreground">
        {t(
          "project.worktreeList.dirtyWorktreeDescription",
          "Git refused to remove this worktree because it has uncommitted or untracked files. You can force removal if you are sure those files can be discarded.",
        )}
      </p>
    </>
  );
}

function DestroyScriptFailedNotice({ error }: { error: string | null }) {
  const { t } = useUiTranslation();
  return (
    <>
      <div className="font-medium text-foreground">
        {t("project.worktreeList.destroyScriptFailed", "Destroy commands failed")}
      </div>
      <p className="text-muted-foreground">
        {t(
          "project.worktreeList.destroyScriptFailedDescription",
          "The project's destroy commands run before the worktree is removed. One of them failed, so the worktree was kept. Fix them in Git & Automation and retry, or remove the worktree without running them.",
        )}
      </p>
      {error ? (
        <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-[11px] text-foreground">
          {error}
        </pre>
      ) : null}
    </>
  );
}

export function WorktreeList({ projectId }: { projectId: number }) {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const { data: worktrees, isLoading } = useListProjectWorktrees({ project_id: projectId });
  const mutationCallbacks = createMutationCallbacks(queryClient, projectId);
  const deleteWorktree = useDeleteWorktree({ mutation: mutationCallbacks });
  const removeOrphan = useRemoveOrphanWorktree({ mutation: mutationCallbacks });

  const [confirmPath, setConfirmPath] = useState<string | null>(null);
  const [deletingPaths, setDeletingPaths] = useState<Set<string>>(new Set());
  const [blocked, setBlocked] = useState<RemovalBlock | null>(null);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-4 text-xs text-muted-foreground">
        <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
        {t("project.worktreeList.loadingWorktrees", "Loading worktrees…")}
      </div>
    );
  }

  if (!worktrees?.length) {
    return (
      <p className="py-3 text-center text-xs text-muted-foreground">
        {t("project.worktreeList.noWorktrees", "No worktrees")}
      </p>
    );
  }

  function removeWorktree(
    wt: NonNullable<typeof worktrees>[number],
    consent: RemovalConsent,
  ): void {
    setDeletingPaths((prev) => new Set(prev).add(wt.path));
    const onSettled = () =>
      setDeletingPaths((prev) => {
        const next = new Set(prev);
        next.delete(wt.path);
        return next;
      });
    const onSuccess = (result: GitSuccessResponse) => {
      if (result.success) return;
      const block = removalBlock(wt.path, result, consent);
      if (block) {
        setBlocked(block);
      } else {
        toast.error(
          result.error ??
            translateUi("project.worktreeList.failedToRemoveWorktree", "Failed to remove worktree"),
        );
      }
    };
    if (wt.feature_id) {
      deleteWorktree.mutate(
        { params: { project_id: projectId, feature_id: wt.feature_id, ...consent } },
        { onSuccess, onSettled },
      );
    } else {
      removeOrphan.mutate(
        { data: { project_id: projectId, worktree_path: wt.path, ...consent } },
        { onSuccess, onSettled },
      );
    }
  }

  function handleDelete(wt: NonNullable<typeof worktrees>[number]): void {
    if (confirmPath !== wt.path) {
      setConfirmPath(wt.path);
      return;
    }
    setConfirmPath(null);
    removeWorktree(wt, NO_CONSENT);
  }

  function forceDelete(wt: NonNullable<typeof worktrees>[number]): void {
    if (blocked?.path !== wt.path) return;
    setBlocked(null);
    removeWorktree(wt, consentPast(blocked));
  }

  return (
    // A phone scrolls the page it sits in, never a box inside it.
    <div className="max-h-[240px] space-y-1 overflow-y-auto pr-1 phone:max-h-none phone:overflow-visible phone:pr-0">
      {worktrees.map((wt) => (
        <WorktreeRow
          key={wt.path}
          worktree={wt}
          deleting={deletingPaths.has(wt.path)}
          confirming={confirmPath === wt.path}
          blocked={blocked?.path === wt.path ? blocked : null}
          onDelete={handleDelete}
          onForceDelete={forceDelete}
          onBlockedChange={(nextBlocked) => !nextBlocked && setBlocked(null)}
        />
      ))}
    </div>
  );
}
