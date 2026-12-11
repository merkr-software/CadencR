import { useCallback, useId, useState, type FormEvent } from "react";
import type { ProjectCloneState } from "@/hooks/useProjectClone";
import { GitBranch, Loader2, WifiOff } from "lucide-react";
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
import { cloneOverallPercent, cloneStageLabel, cloneTransferLabel } from "@/lib/project-clone";

/**
 * "Clone from a URL": paste a git remote, watch the clone, then the project
 * opens. Closing is held while git runs; the clone is cancelled from here.
 * While the service cannot be reached the dialog can close: the clone goes
 * on without it.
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
  const busy = state.kind === "starting" || (state.kind === "running" && !state.trackingLost);
  const canSubmit =
    state.kind !== "starting" &&
    state.kind !== "running" &&
    url.trim().length > 0 &&
    state.kind !== "failed";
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
            disabled={state.kind === "starting" || state.kind === "running"}
            onChange={(value) => {
              setUrl(value);
              if (state.kind === "failed") clone.reset();
            }}
          />
          {state.kind === "running" ? (
            <CloneProgressPanel
              progress={state.job.progress}
              destination={state.job.destination}
              trackingLost={state.trackingLost}
            />
          ) : null}
          {state.kind === "failed" ? (
            <CloneErrorCard
              error={state.error}
              text={state.text}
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
  trackingLost,
}: {
  progress: CloneProgress;
  destination: string;
  trackingLost: boolean;
}) {
  const { t } = useUiTranslation();
  const percent = cloneOverallPercent(progress);
  const transfer = cloneTransferLabel(progress, t);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 text-foreground">
          {percent === null ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
          {cloneStageLabel(progress)}
        </span>
        {transfer ? (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {transfer}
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
      {trackingLost ? (
        <p role="status" className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <WifiOff className="mt-0.5 size-3 shrink-0" aria-hidden />
          {t(
            "project.clone.trackingLost",
            "Cadencr cannot reach this clone right now and keeps trying. The clone goes on; you can close this window.",
          )}
        </p>
      ) : null}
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
  const closable = state.kind === "running" ? state.trackingLost : !working;
  return (
    <DialogFooter>
      {state.kind === "running" ? (
        <Button type="button" variant="outline" onClick={onStop} disabled={state.cancelling}>
          {state.cancelling ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {state.cancelling
            ? t("project.clone.cancelling", "Cancelling…")
            : t("project.clone.cancel", "Cancel clone")}
        </Button>
      ) : null}
      {state.kind !== "running" || state.trackingLost ? (
        <Button type="button" variant="outline" onClick={onClose} disabled={!closable}>
          {t("common.close", "Close")}
        </Button>
      ) : null}
      {state.kind === "failed" ? null : (
        <Button type="submit" disabled={!canSubmit}>
          {working ? <Loader2 className="animate-spin" aria-hidden /> : <GitBranch aria-hidden />}
          {working ? t("project.clone.cloning", "Cloning…") : t("project.clone.submit", "Clone")}
        </Button>
      )}
    </DialogFooter>
  );
}
