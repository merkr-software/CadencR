import { UiTrans, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useCallback, type ReactElement } from "react";
import { AlertTriangle, ArrowRight, RefreshCw } from "lucide-react";

import type { GitStatusSnapshot, UpdateBranchStrategy } from "@/api/generated";
import { KeyboardOnlyShortcutHint } from "@/components/KbdShortcut";
import { RadioCardGroup, type RadioCardOption } from "@/components/settings/RadioCardGroup";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { updateOutput } from "@/stores/gitRunOutputStores";
import { GitRunOutputPane } from "./GitRunOutputPane";
import { RunInBackgroundFooter } from "./RunInBackgroundFooter";
import { resolveGitUpdateSource, type GitUpdateSource } from "./useGitAction";
import { useDialogSubmitShortcut } from "./useDialogSubmitShortcut";
import type { UpdateSubmissionController } from "./useUpdateSubmission";

const ESC_KEYS: string[] = ["esc"];
const SUBMIT_KEYS: string[] = ["cmd", "enter"];

function strategyOptions(t: UiTranslator): readonly RadioCardOption<UpdateBranchStrategy>[] {
  return [
    {
      value: "rebase",
      label: t("workspace.git.updateBranchDialog.rebase", "Rebase"),
      description: t(
        "workspace.git.updateBranchDialog.replayTheCurrentBranchSCommitsOn",
        "Replay the current branch's commits on the selected update source.",
      ),
    },
    {
      value: "merge",
      label: t("workspace.git.updateBranchDialog.merge", "Merge"),
      description: t(
        "workspace.git.updateBranchDialog.mergeTheSelectedUpdateSourceIntoThe",
        "Merge the selected update source into the current branch.",
      ),
    },
  ];
}

interface UpdateBranchDialogProps {
  featureId: number;
  open: boolean;
  snapshot: GitStatusSnapshot;
  disabledReason: string | null;
  /**
   * Lives above the dialog (`useGitActionController`): closing the dialog
   * mid-update backgrounds the run, and reopening shows it again.
   */
  submission: UpdateSubmissionController;
}

export default function UpdateBranchDialog({
  featureId,
  open,
  snapshot,
  disabledReason,
  submission,
}: UpdateBranchDialogProps): ReactElement {
  const { t } = useUiTranslation();
  const { outcome, submitting, submit, onDialogOpenChange, strategy, setStrategy } = submission;
  const failed = outcome === "error";
  const source = resolveGitUpdateSource(snapshot);
  // An in-flight update reports "Update request in progress": that is this
  // run, shown below, not a reason to refuse.
  const blockedReason = submitting ? null : disabledReason;

  const handleUpdate = useCallback((): void => {
    if (submitting || blockedReason) return;
    void submit({ strategy, branch: snapshot.current_branch, source: source.branch });
  }, [blockedReason, snapshot.current_branch, source.branch, strategy, submit, submitting]);

  // ⌘/Ctrl+Enter updates, and while the update runs sends it to the background.
  useDialogSubmitShortcut({
    open,
    enabled: submitting || blockedReason === null,
    onSubmit: () => (submitting ? onDialogOpenChange(false) : handleUpdate()),
  });

  return (
    <Dialog open={open} onOpenChange={onDialogOpenChange}>
      <DialogContent className="grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RefreshCw className="size-5" />
            {submitting
              ? t(
                  "workspace.git.updateBranchDialog.updatingCurrentBranch",
                  "Updating current branch",
                )
              : failed
                ? t("workspace.git.updateBranchDialog.updateFailedTitle", "Update failed")
                : t(
                    "workspace.git.updateBranchDialog.updateCurrentBranch",
                    "Update current branch",
                  )}
          </DialogTitle>
          {submitting && (
            <DialogDescription>
              {t(
                "workspace.git.updateBranchDialog.youCanKeepThisOpen",
                "You can keep this open or continue in the background.",
              )}
            </DialogDescription>
          )}
        </DialogHeader>

        <DialogBody className="space-y-4">
          <BranchDirection currentBranch={snapshot.current_branch} source={source} />
          {(submitting || failed) && (
            <GitRunOutputPane
              featureId={featureId}
              output={updateOutput}
              // The run echoes its exact command; the strategy shown may be
              // one picked since, or not this device's run at all.
              command="git"
              runningHint={t(
                "workspace.git.updateBranchDialog.updateRunningHint",
                "The update is running — you can safely continue in the background.",
              )}
            />
          )}
          {!submitting && (
            <>
              <DivergenceCounts source={source} />
              <div className="space-y-2">
                <div className="text-sm font-medium">
                  {t("workspace.git.updateBranchDialog.updateStrategy", "Update strategy")}
                </div>
                <RadioCardGroup<UpdateBranchStrategy>
                  ariaLabel={t(
                    "workspace.git.updateBranchDialog.updateStrategy",
                    "Update strategy",
                  )}
                  value={strategy}
                  onChange={setStrategy}
                  options={strategyOptions(t)}
                  layout="grid"
                  disabled={blockedReason !== null}
                />
              </div>
              {blockedReason && <UpdateError message={blockedReason} />}
            </>
          )}
        </DialogBody>

        <UpdateBranchFooter
          disabledReason={blockedReason}
          submitting={submitting}
          failed={failed}
          onCancel={() => onDialogOpenChange(false)}
          onSubmit={handleUpdate}
        />
      </DialogContent>
    </Dialog>
  );
}

function BranchDirection({
  currentBranch,
  source,
}: {
  currentBranch: string;
  source: GitUpdateSource;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="rounded-md border border-border bg-card p-3">
      <div className="flex min-w-0 items-center gap-2 font-mono text-sm">
        <code className="truncate" title={source.branch}>
          {source.branch}
        </code>
        <ArrowRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-label={t("workspace.git.updateBranchDialog.updates", "updates")}
        />
        <code className="truncate" title={currentBranch}>
          {currentBranch}
        </code>
      </div>
      <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
        {source.kind === "target" ? (
          <UiTrans
            i18nKey="workspace.git.updateBranchDialog.exactTarget"
            defaults="Exact target ref: <ref>{{branch}}</ref>"
            values={{ branch: source.branch }}
            components={{ ref: <code /> }}
          />
        ) : (
          <UiTrans
            i18nKey="workspace.git.updateBranchDialog.exactUpstream"
            defaults="Exact upstream ref: <ref>{{branch}}</ref>"
            values={{ branch: source.branch }}
            components={{ ref: <code /> }}
          />
        )}
      </p>
    </div>
  );
}

function DivergenceCounts({ source }: { source: GitUpdateSource }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm">
      <div className="rounded-md border border-border p-3">
        <dt className="text-xs text-muted-foreground">
          {source.kind === "target"
            ? t("workspace.git.updateBranchDialog.behindTarget", "Behind target")
            : t("workspace.git.updateBranchDialog.behindUpstream", "Behind upstream")}
        </dt>
        <dd className="mt-1 font-mono text-base">{source.behind}</dd>
      </div>
      <div className="rounded-md border border-border p-3">
        <dt className="text-xs text-muted-foreground">
          {source.kind === "target"
            ? t("workspace.git.updateBranchDialog.aheadTarget", "Ahead of target")
            : t("workspace.git.updateBranchDialog.aheadUpstream", "Ahead of upstream")}
        </dt>
        <dd className="mt-1 font-mono text-base">{source.ahead}</dd>
      </div>
    </dl>
  );
}

function UpdateError({ message }: { message: string }): ReactElement {
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p className="min-w-0 whitespace-pre-wrap wrap-anywhere">{message}</p>
    </div>
  );
}

function UpdateBranchFooter({
  disabledReason,
  submitting,
  failed,
  onCancel,
  onSubmit,
}: {
  disabledReason: string | null;
  submitting: boolean;
  failed: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  if (submitting) {
    return <RunInBackgroundFooter onClose={onCancel} />;
  }
  return (
    <DialogFooter>
      <Button variant="outline" onClick={onCancel}>
        {t("workspace.git.updateBranchDialog.cancel", "Cancel")}
        <KeyboardOnlyShortcutHint keys={ESC_KEYS} />
      </Button>
      <Button
        onClick={onSubmit}
        disabled={disabledReason !== null}
        title={
          disabledReason ??
          t("workspace.git.updateBranchDialog.updateCurrentBranch", "Update current branch")
        }
      >
        {failed
          ? t("workspace.git.updateBranchDialog.retryUpdate", "Retry update")
          : t("workspace.git.updateBranchDialog.updateBranch", "Update branch")}
        <KeyboardOnlyShortcutHint keys={SUBMIT_KEYS} />
      </Button>
    </DialogFooter>
  );
}
