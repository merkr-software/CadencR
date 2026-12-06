import { useUiTranslation } from "@/lib/i18n/ui";
import { Fragment, useCallback, useEffect, useRef, type ReactElement } from "react";
import { AlertTriangle, GitMerge } from "lucide-react";

import { useGetWorkspaceSetting } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { KeyboardOnlyShortcutHint } from "@/components/KbdShortcut";
import { RadioCardGroup } from "@/components/settings/RadioCardGroup";
import { gitMergeRadioOptions } from "@/components/settings/gitMergeRadioOptions";
import { GIT_MERGE_MODE_KEY, parseGitMergeMode, type GitMergeMode } from "@/lib/git-merge-mode";
import { mergeOutput } from "@/stores/gitRunOutputStores";
import { selectGitStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { GitRunOutputPane } from "./GitRunOutputPane";
import { RunInBackgroundFooter } from "./RunInBackgroundFooter";
import { useDialogSubmitShortcut } from "./useDialogSubmitShortcut";
import type { MergeSubmissionController } from "./useMergeSubmission";

// Hoisted to module scope so the `KbdShortcut` `keys` prop is reference-stable
// across renders — otherwise every dialog re-render would create fresh arrays
// and defeat any memoization inside the badge component.
const ESC_KEYS: string[] = ["esc"];
const SUBMIT_KEYS: string[] = ["cmd", "enter"];
// Cap on rendered conflict-file rows. A pathological merge can flag hundreds
// of files; per `frontend-performance.md` we don't render unbounded lists.
// The user only needs to see *which* files conflicted — they'll resolve them
// in the editor / git tools, not by reading this list. 50 is enough to scan.
const MAX_CONFLICT_ROWS = 50;

interface MergeDialogProps {
  featureId: number;
  open: boolean;
  /**
   * Lives above the dialog (`useGitActionController`): closing the dialog
   * mid-merge backgrounds the run, and reopening shows it again.
   */
  submission: MergeSubmissionController;
}

interface MergeOptionsProps {
  effectiveMode: GitMergeMode;
  saveAsDefault: boolean;
  onModeChange: (mode: GitMergeMode) => void;
  onSaveAsDefaultChange: (checked: boolean) => void;
}

function MergeOptions({
  effectiveMode,
  saveAsDefault,
  onModeChange,
  onSaveAsDefaultChange,
}: MergeOptionsProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      <div className="space-y-2">
        <div className="text-sm font-medium">
          {t("workspace.git.mergeDialog.mergeOption", "Merge option")}
        </div>
        <RadioCardGroup<GitMergeMode>
          ariaLabel={t("workspace.git.mergeDialog.mergeOption", "Merge option")}
          value={effectiveMode}
          onChange={onModeChange}
          options={gitMergeRadioOptions(t)}
          layout="grid"
        />
      </div>

      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={saveAsDefault}
          onCheckedChange={(checked) => onSaveAsDefaultChange(checked === true)}
        />
        {t("workspace.git.mergeDialog.saveAsDefault", "Save as default")}
      </label>
    </>
  );
}

function MergeConflicts({ files }: { files: string[] }): ReactElement {
  const alertRef = useRef<HTMLDivElement>(null);
  // On a phone the list lands below the output, out of view.
  useEffect(() => {
    alertRef.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div
      ref={alertRef}
      role="alert"
      className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <ConflictFileList files={files} />
      </div>
    </div>
  );
}

function MergeFooter({
  submitting,
  failed,
  onClose,
  onMerge,
}: {
  submitting: boolean;
  failed: boolean;
  onClose: () => void;
  onMerge: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  if (submitting) {
    return <RunInBackgroundFooter onClose={onClose} />;
  }
  return (
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>
        {t("workspace.git.mergeDialog.cancel", "Cancel")}
        <KeyboardOnlyShortcutHint keys={ESC_KEYS} />
      </Button>
      <Button onClick={onMerge}>
        {failed
          ? t("workspace.git.mergeDialog.retryMerge", "Retry merge")
          : t("workspace.git.mergeDialog.merge", "Merge")}
        <KeyboardOnlyShortcutHint keys={SUBMIT_KEYS} />
      </Button>
    </DialogFooter>
  );
}

export default function MergeDialog({
  featureId,
  open,
  submission,
}: MergeDialogProps): ReactElement {
  const { t } = useUiTranslation();
  const snapshot = useGitStatusStore(selectGitStatus(featureId));
  const setting = useGetWorkspaceSetting(GIT_MERGE_MODE_KEY, { query: { enabled: open } });
  const { outcome, submitting, submit, onDialogOpenChange, conflictFiles } = submission;
  const effectiveMode = submission.mode ?? parseGitMergeMode(setting.data?.value);
  const failed = outcome === "error";

  const handleMerge = useCallback((): void => {
    if (submitting) return;
    void submit({ mode: effectiveMode, saveAsDefault: submission.saveAsDefault });
  }, [effectiveMode, submission.saveAsDefault, submit, submitting]);

  // ⌘/Ctrl+Enter merges, and while the merge runs sends it to the background.
  useDialogSubmitShortcut({
    open,
    onSubmit: () => (submitting ? onDialogOpenChange(false) : handleMerge()),
  });

  return (
    <Dialog open={open} onOpenChange={onDialogOpenChange}>
      <DialogContent
        // Radix's default `onOpenAutoFocus` puts focus on the first focusable
        // descendant — here, the first `RadioCardGroup` card. That focus ring
        // contradicts the *selected* card (the user's saved default may be
        // `--no-ff`, not the first option), so we suppress the initial focus
        // entirely and rely on the radio's own `selected` styling. The
        // document-level submit shortcut keeps ⌘/Ctrl+Enter available
        // immediately, even before the user clicks inside the modal.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitMerge className="size-5" />
            {submitting
              ? t("workspace.git.mergeDialog.mergingBranch", "Merging branch")
              : failed
                ? t("workspace.git.mergeDialog.mergeFailedTitle", "Merge failed")
                : t("workspace.git.mergeDialog.mergeBranch", "Merge branch")}
          </DialogTitle>
          {submitting && (
            <DialogDescription>
              {t(
                "workspace.git.mergeDialog.youCanKeepThisOpen",
                "You can keep this open or continue in the background.",
              )}
            </DialogDescription>
          )}
        </DialogHeader>

        {/* Header and footer stay pinned while a long conflict list scrolls, so
            Merge/Cancel never leave a phone screen. */}
        <DialogBody className="space-y-4">
          <div className="rounded-md border p-3 text-sm">
            <div className="font-mono wrap-anywhere">
              {snapshot?.current_branch ?? "current"} → {snapshot?.target_branch ?? "target"}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "workspace.git.mergeDialog.remoteTargetsSuchAsOriginMainAreMerged",
                "Remote targets such as origin/main are merged into their local branch, e.g. main.",
              )}
            </p>
          </div>
          {(submitting || failed) && (
            <GitRunOutputPane
              featureId={featureId}
              output={mergeOutput}
              command="git merge"
              runningHint={t(
                "workspace.git.mergeDialog.mergeRunningHint",
                "The merge is running — you can safely continue in the background.",
              )}
            />
          )}
          {failed && conflictFiles && <MergeConflicts files={conflictFiles} />}
          {!submitting && (
            <MergeOptions
              effectiveMode={effectiveMode}
              saveAsDefault={submission.saveAsDefault}
              onModeChange={submission.setMode}
              onSaveAsDefaultChange={submission.setSaveAsDefault}
            />
          )}
        </DialogBody>

        <MergeFooter
          submitting={submitting}
          failed={failed}
          onClose={() => onDialogOpenChange(false)}
          onMerge={handleMerge}
        />
      </DialogContent>
    </Dialog>
  );
}

function ConflictFileList({ files }: { files: string[] }): ReactElement {
  const { t } = useUiTranslation();
  const visible = files.slice(0, MAX_CONFLICT_ROWS);
  const overflow = files.length - visible.length;
  return (
    <div>
      <p className="text-xs uppercase tracking-wide opacity-80">
        {t("workspace.git.mergeDialog.conflictingFiles", "Conflicting files", {
          count: files.length,
          defaultValue_one: "Conflicting file",
        })}
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 font-mono text-xs wrap-anywhere">
        {visible.map((file) => (
          <li key={file}>
            <BreakablePath path={file} />
          </li>
        ))}
      </ul>
      {overflow > 0 && (
        <p className="mt-1 text-xs opacity-80">
          {t("workspace.git.mergeDialog.overflow", "+ {{count, number}} more files", {
            count: overflow,
            defaultValue_one: "+ {{count, number}} more file",
          })}
        </p>
      )}
    </div>
  );
}

// Lets a long path wrap after a `/` rather than mid-segment on narrow screens;
// `wrap-anywhere` on the list still splits a single over-long segment.
function BreakablePath({ path }: { path: string }): ReactElement {
  const segments = path.split("/");
  return (
    <>
      {segments.map((segment, index) => (
        <Fragment key={index}>
          {segment}
          {index < segments.length - 1 && (
            <>
              /<wbr />
            </>
          )}
        </Fragment>
      ))}
    </>
  );
}
