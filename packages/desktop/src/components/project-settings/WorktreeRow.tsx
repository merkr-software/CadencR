import type { ReactElement } from "react";
import { AlertTriangle, GitBranch, Loader2, Trash2 } from "lucide-react";
import type { ProjectWorktreeInfo } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DESTROY_SCRIPT_FAILED } from "@/lib/archive-cleanup-report";
import { getFileName } from "@/lib/file-language";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { RemovalBlock } from "./worktree-removal";

interface WorktreeRowProps {
  worktree: ProjectWorktreeInfo;
  deleting: boolean;
  confirming: boolean;
  blocked: RemovalBlock | null;
  /** Whether the refusal is open: one at a time, and only while the list shows. */
  explaining: boolean;
  onDelete: (worktree: ProjectWorktreeInfo) => void;
  onCancelConfirm: () => void;
  onForceDelete: (worktree: ProjectWorktreeInfo) => void;
  onExplain: (path: string) => void;
  onDismiss: (path: string) => void;
}

/**
 * One worktree: whose it is and where, its branch in a column of its own (under
 * the path when the card is narrow), then its removal.
 */
export function WorktreeRow(props: WorktreeRowProps): ReactElement {
  const { worktree, deleting } = props;
  const { t } = useUiTranslation();
  // A worktree no conversation uses is known by its folder.
  const title = worktree.feature_title ?? getFileName(worktree.path);
  return (
    <li className="flex min-h-14 items-center gap-3 py-2 pr-3 pl-5">
      <div className="grid min-w-0 flex-1 items-center gap-x-6 gap-y-1 @xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium" title={title}>
            {title}
          </div>
          {/* Cut at the start: worktrees share their parent folder, not their name. */}
          <div
            dir="rtl"
            className="truncate text-left font-mono text-[11px] text-muted-foreground"
            title={worktree.path}
          >
            <bdi dir="ltr">{worktree.path}</bdi>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
          <GitBranch className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate" title={worktree.branch}>
            {worktree.branch}
          </span>
        </div>
      </div>
      {deleting ? (
        <div role="status" className="grid size-8 shrink-0 place-items-center phone:size-11">
          <Loader2
            className="size-3.5 animate-spin text-muted-foreground"
            aria-label={t("project.worktreeList.removing", "Removing worktree…")}
          />
        </div>
      ) : (
        <RemoveWorktree {...props} />
      )}
    </li>
  );
}

/** The first click asks, in words; the second removes. Leaving the button takes the question back. */
function RemoveWorktree({
  worktree,
  confirming,
  blocked,
  explaining,
  onDelete,
  onCancelConfirm,
  onForceDelete,
  onExplain,
  onDismiss,
}: WorktreeRowProps): ReactElement {
  const { t } = useUiTranslation();
  const removeLabel = t("project.worktreeList.removeWorktree", "Remove worktree");
  const confirmLabel = t("project.worktreeList.clickAgainToConfirm", "Click again to confirm");
  const blockedLabel = blocked ? blockTitle(blocked, t) : null;
  return (
    <Popover
      open={explaining}
      onOpenChange={(open) => {
        if (!open) onDismiss(worktree.path);
        else if (blocked) onExplain(worktree.path);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={confirming ? "destructive" : "ghost"}
          size={confirming ? "sm" : "icon-sm"}
          className={confirming ? "shrink-0 phone:h-11" : "shrink-0 phone:size-11"}
          // On a refused row the trigger opens the explanation instead.
          onClick={blocked ? undefined : () => onDelete(worktree)}
          onBlur={onCancelConfirm}
          aria-label={
            blockedLabel ?? (confirming ? `${removeLabel}. ${confirmLabel}` : removeLabel)
          }
          title={blockedLabel ?? (confirming ? confirmLabel : removeLabel)}
        >
          {blocked ? (
            <AlertTriangle className="size-3.5 text-[var(--acc-orange)]" aria-hidden />
          ) : confirming ? (
            removeLabel
          ) : (
            <Trash2 className="size-3.5 text-muted-foreground" aria-hidden />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3 text-xs">
        <div className="font-medium text-foreground">{blockedLabel}</div>
        {blocked?.reason === DESTROY_SCRIPT_FAILED ? (
          <DestroyScriptFailedNotice error={blocked.error} />
        ) : (
          <DirtyWorktreeNotice />
        )}
        <Button
          variant="destructive"
          size="sm"
          className="h-auto min-h-8 w-full py-1.5 whitespace-normal phone:min-h-11"
          onClick={() => onForceDelete(worktree)}
        >
          {t("project.worktreeList.forceRemoveWorktree", "Force remove worktree")}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** What stopped the removal, in a few words. */
function blockTitle({ reason }: RemovalBlock, t: UiTranslator): string {
  return reason === DESTROY_SCRIPT_FAILED
    ? t("project.worktreeList.destroyScriptFailed", "Destroy commands failed")
    : t("project.worktreeList.worktreeHasLocalChanges", "Worktree has local changes");
}

function DirtyWorktreeNotice() {
  const { t } = useUiTranslation();
  return (
    <p className="text-muted-foreground">
      {t(
        "project.worktreeList.dirtyWorktreeDescription",
        "Git refused to remove this worktree because it has uncommitted or untracked files. You can force removal if you are sure those files can be discarded.",
      )}
    </p>
  );
}

function DestroyScriptFailedNotice({ error }: { error: string | null }) {
  const { t } = useUiTranslation();
  return (
    <>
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
