import { useUiTranslation, translateUi } from "@/lib/i18n/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { KbdShortcut } from "@/components/KbdShortcut";
import { type UncommittedFile, useGetUncommittedFiles } from "@/api/generated";
import { commitOutput } from "@/stores/useCommitOutputStore";
import { GitRunOutputPane } from "./GitRunOutputPane";
import { RunInBackgroundFooter } from "./RunInBackgroundFooter";
import { UncommittedFileList } from "./UncommittedFileList";
import { useCommitSelection } from "./useCommitSelection";
import { apiErrorMessage } from "@/lib/api-errors";
import { useDialogSubmitShortcut } from "./useDialogSubmitShortcut";
import type { CommitSubmissionController } from "./useCommitSubmission";

const ESC_KEYS: string[] = ["esc"];
const SUBMIT_KEYS: string[] = ["cmd", "enter"];

interface CommitDialogProps {
  featureId: number;
  open: boolean;
  submission: CommitSubmissionController;
}

interface CommitFieldsProps {
  message: string;
  selected: Set<string>;
  files: UncommittedFile[];
  loading: boolean;
  error: unknown;
  onMessageChange: (message: string) => void;
  onToggle: (path: string) => void;
}

function CommitFields({
  message,
  selected,
  files,
  loading,
  error,
  onMessageChange,
  onToggle,
}: CommitFieldsProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-3">
      <Textarea
        value={message}
        onChange={(event) => onMessageChange(event.target.value)}
        placeholder={t("workspace.git.commitDialog.commitMessage", "Commit message")}
        rows={3}
        autoFocus
      />
      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <span>{t("workspace.git.commitDialog.loadingChanges", "Loading changes…")}</span>
        </div>
      ) : error ? (
        <p className="text-sm text-destructive">
          {apiErrorMessage(
            error,
            translateUi(
              "workspace.git.commitDialog.failedToLoadUncommittedFiles",
              "Failed to load uncommitted files.",
            ),
          )}
        </p>
      ) : (
        <UncommittedFileList files={files} selected={selected} onToggle={onToggle} />
      )}
    </div>
  );
}

export default function CommitDialog({
  featureId,
  open,
  submission,
}: CommitDialogProps): ReactElement {
  const { t } = useUiTranslation();
  const [message, setMessage] = useState("");
  const { outcome, submitting, submit, onDialogOpenChange } = submission;
  const filesQuery = useGetUncommittedFiles(
    { feature_id: featureId },
    { query: { enabled: open && !submitting } },
  );
  const files = useMemo(() => filesQuery.data ?? [], [filesQuery.data]);
  const [selected, toggle] = useCommitSelection(open, files);
  const failed = outcome === "error";
  const canSubmit =
    message.trim().length > 0 && selected.size > 0 && !submitting && !filesQuery.isLoading;

  useEffect(() => {
    if (!open) setMessage("");
  }, [open]);

  const handleSubmit = useCallback((): void => {
    if (!canSubmit) return;
    void submit({
      feature_id: featureId,
      message: message.trim(),
      file_paths: Array.from(selected),
    });
  }, [canSubmit, featureId, message, selected, submit]);

  const handleSubmitShortcut = useCallback((): void => {
    if (submitting) onDialogOpenChange(false);
    else handleSubmit();
  }, [handleSubmit, onDialogOpenChange, submitting]);

  useDialogSubmitShortcut({ open, onSubmit: handleSubmitShortcut });

  return (
    <Dialog open={open} onOpenChange={onDialogOpenChange}>
      <DialogContent className="!w-[min(90vw,48rem)] !max-w-[min(90vw,48rem)] sm:!max-w-[min(90vw,48rem)]">
        <DialogHeader>
          <DialogTitle>
            {submitting
              ? t("workspace.git.commitDialog.committingChanges", "Committing changes")
              : failed
                ? t("workspace.git.commitDialog.commitFailed", "Commit failed")
                : t("workspace.git.commitDialog.commitChanges", "Commit changes")}
          </DialogTitle>
          {submitting && (
            <DialogDescription>
              {t(
                "workspace.git.commitDialog.preCommitHooksAreRunningYouCanKeep",
                "Pre-commit hooks are running. You can keep this open or continue in the background.",
              )}
            </DialogDescription>
          )}
          {failed && (
            <DialogDescription>
              {t(
                "workspace.git.commitDialog.reviewTheOutputFixTheProblemThen",
                "Review the output, fix the problem, then update the message or selection and retry.",
              )}
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="min-w-0 space-y-3">
          {(submitting || failed) && (
            // Not the full `git commit -m "<message>"`: a long message would
            // widen the dialog, and the hook output is what matters here.
            <GitRunOutputPane
              featureId={featureId}
              output={commitOutput}
              command="git commit"
              runningHint={t(
                "workspace.git.commitOutputPane.preCommitHooksAreRunningYouCan",
                "Pre-commit hooks are running — you can safely continue in the background.",
              )}
            />
          )}
          {!submitting && (
            <CommitFields
              message={message}
              selected={selected}
              files={files}
              loading={filesQuery.isLoading}
              error={filesQuery.isError ? filesQuery.error : null}
              onMessageChange={setMessage}
              onToggle={toggle}
            />
          )}
        </div>

        <CommitFooter
          submitting={submitting}
          failed={failed}
          canSubmit={canSubmit}
          onSubmit={handleSubmit}
          onClose={() => onDialogOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

interface CommitFooterProps {
  submitting: boolean;
  failed: boolean;
  canSubmit: boolean;
  onSubmit: () => void;
  onClose: () => void;
}

function CommitFooter({
  submitting,
  failed,
  canSubmit,
  onSubmit,
  onClose,
}: CommitFooterProps): ReactElement {
  const { t } = useUiTranslation();
  if (submitting) {
    return <RunInBackgroundFooter onClose={onClose} />;
  }
  return (
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>
        {t("workspace.git.commitDialog.close", "Close")}
        <KbdShortcut keys={ESC_KEYS} variant="hint" />
      </Button>
      <Button onClick={onSubmit} disabled={!canSubmit}>
        {failed
          ? t("workspace.git.commitDialog.retryCommit", "Retry commit")
          : t("workspace.git.commitDialog.commit", "Commit")}
        <KbdShortcut keys={SUBMIT_KEYS} variant="hint" />
      </Button>
    </DialogFooter>
  );
}
