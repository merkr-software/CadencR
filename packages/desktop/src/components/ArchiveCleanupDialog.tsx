import { type UiTranslator, useUiTranslation } from "@/lib/i18n/ui";
import { useState, type ReactElement } from "react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CircleDashedIcon,
  Loader2Icon,
  MinusIcon,
  PauseCircleIcon,
  XCircleIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetArchiveCleanupQueryKey,
  getListArchiveCleanupsQueryKey,
  useGetArchiveCleanup,
  useRetryArchiveCleanup,
  type ArchiveCleanupStatus,
  type CleanupReport,
  type RetryArchiveCleanupRequest,
  type StepOutcome,
} from "@/api/generated";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  DESTROY_SCRIPT_FAILED,
  DIRTY_WORKTREE,
  EXTERNAL_WORKTREE,
  cleanupStepLabel,
  describeStep,
  reportedSteps,
  type ReportedStep,
} from "@/lib/archive-cleanup-report";
import { useArchiveCleanupReviewStore } from "@/stores/archive-cleanup-review-store";

/** Steps the user can push past a refusal or a failure, in run order. */
const FORCED_STEPS = ["destroy_commands", "worktree", "branch"] as const;
type ForcedStep = (typeof FORCED_STEPS)[number];

type ForceAction = {
  action: string;
  request: RetryArchiveCleanupRequest;
  /** Asked first when going past the step loses work. */
  confirm: { title: string; description: string } | null;
};

function removeExternalWorktree(t: UiTranslator): ForceAction {
  return {
    action: t("conversation.archiveCleanupDialog.removeWorktreeAnyway", "Remove worktree anyway"),
    request: { force_remove_worktree: true },
    confirm: {
      title: t(
        "conversation.archiveCleanupDialog.removeAWorktreeCreatedOutsideCadencr",
        "Remove a worktree created outside Cadencr?",
      ),
      description: t(
        "conversation.archiveCleanupDialog.cadencrDidNotCreateThisWorktree",
        "Cadencr did not create this worktree. Removing it deletes its folder and permanently loses any uncommitted or untracked changes in it.",
      ),
    },
  };
}

function forceActions(
  t: UiTranslator,
  cleanup: CleanupReport | undefined,
): Record<ForcedStep, ForceAction> {
  const actions = stepForceActions(t);
  return cleanup?.worktree?.reason === EXTERNAL_WORKTREE
    ? { ...actions, worktree: removeExternalWorktree(t) }
    : actions;
}

function stepForceActions(t: UiTranslator): Record<ForcedStep, ForceAction> {
  return {
    // Past the project's failed destroy commands, not past local changes: the
    // step's card says what is left behind, so the button acts at once.
    destroy_commands: {
      action: t("conversation.archiveCleanupDialog.removeWorktreeAnyway", "Remove worktree anyway"),
      request: { skip_destroy_commands: true },
      confirm: null,
    },
    worktree: {
      action: t(
        "conversation.archiveCleanupDialog.discardChangesRemoveWorktree",
        "Discard changes & remove worktree",
      ),
      request: { force_remove_worktree: true },
      confirm: {
        title: t(
          "conversation.archiveCleanupDialog.discardUncommittedChanges",
          "Discard uncommitted changes?",
        ),
        description: t(
          "conversation.archiveCleanupDialog.theWorktreeHasUncommittedOrUntrackedChanges",
          "The worktree has uncommitted or untracked changes. Removing it anyway permanently loses them.",
        ),
      },
    },
    branch: {
      action: t("conversation.archiveCleanupDialog.deleteUnmergedBranch", "Delete unmerged branch"),
      request: { force_remove_branch: true },
      confirm: {
        title: t(
          "conversation.archiveCleanupDialog.deleteAnUnmergedBranch",
          "Delete an unmerged branch?",
        ),
        description: t(
          "conversation.archiveCleanupDialog.theBranchHasCommitsThatAreNot",
          "The branch has commits that are not merged into its target. Deleting it anyway loses them unless they exist elsewhere (for example a squash-merged pull request).",
        ),
      },
    },
  };
}

/**
 * The cleanup of an archived conversation as the service journaled it, with
 * what the user can do about it: resume the steps an interruption or a
 * failure left, or confirm forcing a step that refused to lose work. Every
 * state shown comes from the service (query + `app/archive_cleanup` events).
 */
export function ArchiveCleanupDialog(): ReactElement {
  const { t } = useUiTranslation();
  const featureId = useArchiveCleanupReviewStore((state) => state.featureId);
  const close = useArchiveCleanupReviewStore((state) => state.close);
  const [confirming, setConfirming] = useState<ForcedStep | null>(null);
  const queryClient = useQueryClient();
  const query = useGetArchiveCleanup(featureId ?? 0, {
    query: { enabled: featureId != null, retry: false },
  });
  const retry = useRetryArchiveCleanup({
    mutation: {
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: getListArchiveCleanupsQueryKey() });
        if (featureId != null) {
          void queryClient.invalidateQueries({ queryKey: getGetArchiveCleanupQueryKey(featureId) });
        }
      },
    },
  });
  const status = query.data;
  const actions = forceActions(t, status?.cleanup);
  const confirm = confirming ? actions[confirming].confirm : null;
  const busy = retry.isPending || status?.running === true;
  const run = (request: RetryArchiveCleanupRequest): Promise<void> =>
    featureId == null
      ? Promise.resolve()
      : retry.mutateAsync({ id: featureId, data: request }).then(
          () => undefined,
          () => undefined,
        );

  return (
    <>
      <Dialog open={featureId != null} onOpenChange={(open) => !open && close()}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("conversation.archiveCleanupDialog.archiveCleanup", "Archive cleanup")}
            </DialogTitle>
            <DialogDescription>
              {status
                ? `“${status.title}”`
                : t(
                    "conversation.archiveCleanupDialog.cleanupOfAnArchivedSession",
                    "Cleanup of an archived session",
                  )}
            </DialogDescription>
          </DialogHeader>
          <CleanupBody query={query} />
          {retry.error != null && (
            <p role="alert" className="text-xs text-destructive">
              {apiErrorMessage(
                retry.error,
                t(
                  "conversation.archiveCleanupDialog.couldNotResumeTheCleanup",
                  "Could not resume the cleanup",
                ),
              )}
            </p>
          )}
          {/* Wraps: a force action beside Resume and Close overflows sm:max-w-md. */}
          <DialogFooter className="sm:flex-wrap">
            {status && !status.settled && (
              <CleanupActions
                status={status}
                busy={busy}
                onResume={() => void run({})}
                onForce={(step) =>
                  actions[step].confirm ? setConfirming(step) : void run(actions[step].request)
                }
              />
            )}
            <Button variant="outline" onClick={close}>
              {t("conversation.archiveCleanupDialog.close", "Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirm != null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        confirmText={
          confirming
            ? actions[confirming].action
            : t("conversation.archiveCleanupDialog.confirm", "Confirm")
        }
        variant="destructive"
        busy={retry.isPending}
        onConfirm={() => (confirming ? run(actions[confirming].request) : undefined)}
      />
    </>
  );
}

function CleanupBody({
  query,
}: {
  query: { isLoading: boolean; error: unknown; data: ArchiveCleanupStatus | undefined };
}): ReactElement {
  const { t } = useUiTranslation();
  if (query.isLoading) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2Icon className="size-3.5 animate-spin" />{" "}
        {t("conversation.archiveCleanupDialog.loadingTheCleanup", "Loading the cleanup…")}
      </p>
    );
  }
  if (query.error != null || !query.data) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {apiErrorMessage(
          query.error,
          t(
            "conversation.archiveCleanupDialog.thisSessionHasNoArchiveCleanup",
            "This session has no archive cleanup",
          ),
        )}
      </p>
    );
  }
  return (
    <ul
      className="space-y-2"
      aria-label={t("conversation.archiveCleanupDialog.cleanupSteps", "Cleanup steps")}
    >
      {reportedSteps(query.data.cleanup).map((entry) => (
        <CleanupStepRow key={entry.name} entry={entry} />
      ))}
    </ul>
  );
}

function CleanupStepRow({ entry }: { entry: ReportedStep }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <li className="flex items-start gap-3 rounded-md border p-3 text-sm">
      <span className="mt-0.5">{statusIcon(entry.step.status, t)}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{cleanupStepLabel(entry.name, t)}</span>
        <span className="block whitespace-pre-line break-words text-xs text-muted-foreground">
          {describeStep(entry, t)}
        </span>
        {entry.name === "destroy_commands" && isForceable(entry.name, entry.step) && (
          <span className="mt-2 block text-xs">
            {t(
              "conversation.archiveCleanupDialog.destroyCommandsFailedDescription",
              "One of the project's destroy commands failed, so the worktree was kept. Removing it anyway deletes it without running them again: what they were meant to clean up (containers, databases) is left as it is.",
            )}
          </span>
        )}
      </span>
    </li>
  );
}

function statusIcon(status: StepOutcome["status"], t: UiTranslator): ReactElement {
  switch (status) {
    case "done":
      return (
        <CheckIcon
          className="size-4 text-primary"
          aria-label={t("conversation.archiveCleanupDialog.done", "Done")}
        />
      );
    case "skipped":
      return (
        <MinusIcon
          className="size-4 text-muted-foreground"
          aria-label={t("conversation.archiveCleanupDialog.skipped", "Skipped")}
        />
      );
    case "running":
      return (
        <Loader2Icon
          className="size-4 animate-spin"
          aria-label={t("conversation.archiveCleanupDialog.inProgress", "In progress")}
        />
      );
    case "pending":
      return (
        <CircleDashedIcon
          className="size-4 text-muted-foreground"
          aria-label={t("conversation.archiveCleanupDialog.pending", "Pending")}
        />
      );
    case "interrupted":
      return (
        <PauseCircleIcon
          className="size-4 text-amber-600 dark:text-amber-400"
          aria-label={t("conversation.archiveCleanupDialog.interrupted", "Interrupted")}
        />
      );
    case "blocked":
      return (
        <AlertTriangleIcon
          className="size-4 text-amber-600 dark:text-amber-400"
          aria-label={t("conversation.archiveCleanupDialog.blocked", "Blocked")}
        />
      );
    case "failed":
      return (
        <XCircleIcon
          className="size-4 text-destructive"
          aria-label={t("conversation.archiveCleanupDialog.failed", "Failed")}
        />
      );
  }
}

function CleanupActions(props: {
  status: ArchiveCleanupStatus;
  busy: boolean;
  onResume: () => void;
  onForce: (step: ForcedStep) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const actions = forceActions(t, props.status.cleanup);
  const blocked = FORCED_STEPS.filter((name) =>
    isForceable(name, props.status.cleanup[name] ?? undefined),
  );
  return (
    <>
      {blocked.map((name) => (
        <Button
          key={name}
          variant="destructive"
          disabled={props.busy}
          onClick={() => props.onForce(name)}
        >
          {actions[name].action}
          {actions[name].confirm ? "…" : null}
        </Button>
      ))}
      <Button disabled={props.busy} aria-busy={props.busy} onClick={props.onResume}>
        {props.busy ? <Loader2Icon className="size-4 animate-spin" /> : null}
        {props.busy
          ? t("conversation.archiveCleanupDialog.cleaningUp", "Cleaning up…")
          : t("conversation.archiveCleanupDialog.resumeCleanup", "Resume cleanup")}
      </Button>
    </>
  );
}

/** What each step's force goes past: the destroy commands' own failure
 * (not a removal already under way, nor an unreadable setting, which Resume
 * retries), the worktree's local changes or its being the user's own, the branch's unmerged commits. */
function isForceable(name: ForcedStep, step: StepOutcome | undefined): boolean {
  if (step?.status !== "blocked") return false;
  switch (name) {
    case "destroy_commands":
      return step.reason === DESTROY_SCRIPT_FAILED;
    case "worktree":
      return step.reason === DIRTY_WORKTREE || step.reason === EXTERNAL_WORKTREE;
    case "branch":
      return true;
  }
}
