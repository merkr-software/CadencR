import { useCallback, useId, useState, type FormEvent } from "react";
import type { ProjectCloneState } from "@/hooks/useProjectClone";
import { GitBranch, Loader2 } from "lucide-react";
import type { CloneJob, CloneProgress, Project } from "@/api/generated";
import { CloneErrorCard } from "@/components/CloneErrorCard";
import { useDialogSubmitShortcut } from "@/components/git-actions/useDialogSubmitShortcut";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ProgressBar } from "@/components/ui/progress-bar";
import { useProjectClone } from "@/hooks/useProjectClone";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cloneOverallPercent, cloneStageLabel } from "@/lib/project-clone";

/** The host part of a job's identity (`host/owner/repo`), for hints. */
/**
 * "Clone from a URL": paste a git remote, watch the clone, then the project
 * opens. Closing is held while git runs; the clone is cancelled from here.
 */
export function CloneProjectDialog({
  onClose,
  onCloned,
}: {
  onClose: () => void;
  onCloned: (project: Project, job: CloneJob) => void;
}) {
  const { t } = useUiTranslation();
  const [url, setUrl] = useState("");
  const finish = useCallback(
    (job: CloneJob) => {
      if (job.project) onCloned(job.project, job);
    },
    [onCloned],
  );
  const clone = useProjectClone(finish);
  const { state } = clone;
  const busy = state.kind === "starting" || state.kind === "running";
  const canSubmit = !busy && url.trim().length > 0 && state.kind !== "failed";
  const submit = useCallback(() => {
    if (canSubmit) clone.begin(url);
  }, [canSubmit, clone, url]);
  useDialogSubmitShortcut({ open: true, enabled: canSubmit, onSubmit: submit });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };
  const failedJob = state.kind === "failed" ? state.job : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg" data-clone-dialog>
        <DialogHeader>
          <DialogTitle>{t("project.clone.title", "Clone from a URL")}</DialogTitle>
          <DialogDescription>
            {t(
              "project.clone.description",
              "Cadencr clones the repository into its own folder on this machine and adds it as a project. Ignored files such as .env are not part of a clone.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <UrlField
            value={url}
            disabled={busy}
            onChange={(value) => {
              setUrl(value);
              if (state.kind === "failed") clone.reset();
            }}
          />
          {state.kind === "running" ? (
            <CloneProgressPanel progress={state.job.progress} destination={state.job.destination} />
          ) : null}
          {state.kind === "failed" ? (
            <CloneErrorCard
              error={state.error}
              host={failedJob?.identity.split("/")[0] ?? ""}
              onRetry={() => clone.begin(url)}
            />
          ) : null}
          {clone.cancelError ? (
            <p role="alert" className="text-xs text-destructive">
              {t("project.clone.cancelFailed", "The clone could not be cancelled. Try again.")}
            </p>
          ) : null}
          <CloneDialogFooter
            state={state}
            canSubmit={canSubmit}
            onStop={clone.stop}
            onClose={onClose}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CloneProgressPanel({
  progress,
  destination,
}: {
  progress: CloneProgress;
  destination: string;
}) {
  const { t } = useUiTranslation();
  const percent = cloneOverallPercent(progress);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 text-foreground">
          {percent === null ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
          {cloneStageLabel(progress)}
        </span>
        {progress.transfer ? (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {progress.transfer}
          </span>
        ) : null}
      </div>
      {percent === null ? null : (
        <ProgressBar
          completed={percent}
          total={100}
          showCount={false}
          indicatorClassName="bg-primary"
          aria-label={t("project.clone.progress", "Clone progress")}
        />
      )}
      <p className="truncate font-mono text-[11px] text-muted-foreground" title={destination}>
        {destination}
      </p>
    </div>
  );
}

function UrlField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useUiTranslation();
  const inputId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-xs font-medium text-muted-foreground">
        {t("project.clone.urlLabel", "Repository URL")}
      </label>
      <Input
        id={inputId}
        autoFocus
        spellCheck={false}
        autoComplete="off"
        value={value}
        disabled={disabled}
        placeholder="git@github.com:owner/repo.git"
        className="font-mono text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** Close, or cancel a running clone; Clone until a failure offers Retry instead. */
function CloneDialogFooter({
  state,
  canSubmit,
  onStop,
  onClose,
}: {
  state: ProjectCloneState;
  canSubmit: boolean;
  onStop: () => void;
  onClose: () => void;
}) {
  const { t } = useUiTranslation();
  const working = state.kind === "starting" || state.kind === "running" || state.kind === "done";
  return (
    <DialogFooter>
      {state.kind === "running" ? (
        <Button type="button" variant="outline" onClick={onStop} disabled={state.cancelling}>
          {state.cancelling ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {state.cancelling
            ? t("project.clone.cancelling", "Cancelling…")
            : t("project.clone.cancel", "Cancel clone")}
        </Button>
      ) : (
        <Button type="button" variant="outline" onClick={onClose} disabled={working}>
          {t("common.close", "Close")}
        </Button>
      )}
      {state.kind === "failed" ? null : (
        <Button type="submit" disabled={!canSubmit}>
          {working ? <Loader2 className="animate-spin" aria-hidden /> : <GitBranch aria-hidden />}
          {working ? t("project.clone.cloning", "Cloning…") : t("project.clone.submit", "Clone")}
        </Button>
      )}
    </DialogFooter>
  );
}
