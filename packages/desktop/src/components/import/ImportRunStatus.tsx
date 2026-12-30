import { useMemo, useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { Virtuoso } from "react-virtuoso";
import type { SkipReason } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { importKey } from "@/lib/imports/import-candidates";
import { retryImportJob } from "@/lib/imports/import-runner";
import { ProviderIcon, useProviderMetadata } from "@/lib/provider-icons";
import {
  dismissImportRun,
  importRunTotals,
  isRunActive,
  type ImportRun,
  type ImportRunJob,
  type ImportRunTotals,
} from "@/stores/import-run-store";

interface ImportRunStatusProps {
  projectId: number;
  run: ImportRun;
  /** Opens an imported conversation. Without it, the outcome lists only what was left out. */
  onOpen?: (featureId: number) => void;
}

/** An import as one thing, whatever the number of agents: its progress, then its outcome. */
export function ImportRunStatus({ projectId, run, onOpen }: ImportRunStatusProps): ReactElement {
  const totals = importRunTotals(run);
  const outcomes = useMemo(() => runOutcomes(run, onOpen !== undefined), [run, onOpen]);
  const active = isRunActive(run);
  return (
    <div className="space-y-3 px-5 py-4 phone:px-4">
      {active ? (
        <RunProgress totals={totals} />
      ) : (
        <RunSummary totals={totals} onDismiss={() => dismissImportRun(projectId)} />
      )}
      {run.jobs
        .filter((job) => job.phase === "failed")
        .map((job) => (
          <FailedJob key={job.provider} projectId={projectId} job={job} />
        ))}
      {!active && outcomes.length > 0 ? <OutcomeList outcomes={outcomes} onOpen={onOpen} /> : null}
    </div>
  );
}

function RunProgress({ totals }: { totals: ImportRunTotals }): ReactElement {
  const { t } = useUiTranslation();
  const { completed, total } = totals;
  const label = t("conversation.import.importing", "Importing conversations…");
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <p role="status" className="text-[13px] font-medium">
          {label}
        </p>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t("conversation.import.progress", "{{completed}} of {{total}}", { completed, total })}
        </span>
      </div>
      <Progress aria-label={label} value={(completed / total) * 100} />
      <p className="text-xs text-muted-foreground">
        {t(
          "conversation.import.background",
          "You can carry on, the import continues in the background.",
        )}
      </p>
    </div>
  );
}

function RunSummary({
  totals,
  onDismiss,
}: {
  totals: ImportRunTotals;
  onDismiss: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const missing = totals.skipped + totals.failed;
  return (
    <div className="flex items-center gap-2.5">
      {totals.imported > 0 && totals.failed === 0 ? (
        <CheckCircle2 className="size-4 shrink-0 text-[var(--acc-green)]" aria-hidden />
      ) : (
        <AlertTriangle className="size-4 shrink-0 text-[var(--acc-orange)]" aria-hidden />
      )}
      <p role="status" className="min-w-0 flex-1 text-[13px] font-medium">
        {t("conversation.import.importedCount", {
          count: totals.imported,
          defaultValue_one: "{{count}} conversation imported",
          defaultValue_other: "{{count}} conversations imported",
        })}
        {missing > 0 ? (
          <span className="font-normal text-muted-foreground">
            {" · "}
            {t("conversation.import.notImportedCount", {
              count: missing,
              defaultValue_one: "{{count}} not imported",
              defaultValue_other: "{{count}} not imported",
            })}
          </span>
        ) : null}
      </p>
      <Button
        variant="ghost"
        size="icon-sm"
        className="-my-1 -mr-1.5 phone:size-11"
        aria-label={t("conversation.import.dismiss", "Dismiss this result")}
        onClick={onDismiss}
      >
        <X className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

/** One agent's part refused as a whole: why, and the same conversations again. */
function FailedJob({ projectId, job }: { projectId: number; job: ImportRunJob }): ReactElement {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const agent = useProviderMetadata(job.provider)?.label ?? job.provider;
  return (
    <div role="alert" className="flex items-center gap-3">
      <ProviderIcon providerId={job.provider} alt="" className="size-4 shrink-0 rounded-sm" />
      <p className="min-w-0 flex-1 text-xs break-words text-destructive">
        {t("conversation.import.jobFailed", "Couldn't import from {{agent}}: {{error}}", {
          agent,
          error: job.error ?? "",
        })}
      </p>
      <Button
        variant="raised"
        size="sm"
        className="phone:h-11"
        aria-label={t("conversation.import.retryAgent", "Retry {{agent}}", { agent })}
        onClick={() => retryImportJob(client, projectId, job.provider)}
      >
        {t("conversation.import.retry", "Retry")}
      </Button>
    </div>
  );
}

interface Outcome {
  key: string;
  provider: string;
  title: string;
  /** Set when it was imported; otherwise `reason` says why not. */
  featureId: number | null;
  reason: SkipReason | null;
}

/** What was left out first: it is what may need the user. */
function runOutcomes({ jobs }: ImportRun, withImported: boolean): Outcome[] {
  const skipped: Outcome[] = [];
  const imported: Outcome[] = [];
  for (const { provider, sessions, ...job } of jobs) {
    const titles = new Map(sessions.map(({ id, title }) => [id, title]));
    const outcome = (id: string) => ({
      key: importKey(provider, id),
      provider,
      title: titles.get(id) ?? id,
    });
    for (const { source_session_id: id, reason } of job.skipped) {
      skipped.push({ ...outcome(id), featureId: null, reason });
    }
    for (const { source_session_id: id, feature_id: featureId } of job.imported) {
      imported.push({ ...outcome(id), featureId, reason: null });
    }
  }
  return withImported ? [...skipped, ...imported] : skipped;
}

const SHORT_LIST = 5;
const LONG_LIST_ROWS = 8;

function OutcomeList({
  outcomes,
  onOpen,
}: {
  outcomes: readonly Outcome[];
  onOpen?: (featureId: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [expanded, setExpanded] = useState(false);
  // One more row takes no more room than the button that would hide it.
  const isShort = outcomes.length <= SHORT_LIST + 1;
  if (expanded && !isShort) {
    const rows = Math.min(outcomes.length, LONG_LIST_ROWS);
    return (
      <Virtuoso
        data={outcomes}
        computeItemKey={(_, outcome) => outcome.key}
        style={{ height: `calc(${rows} * var(--import-outcome-row))` }}
        className="[--import-outcome-row:2.25rem] phone:[--import-outcome-row:2.75rem]"
        itemContent={(_, outcome) => <OutcomeRow outcome={outcome} onOpen={onOpen} />}
      />
    );
  }
  return (
    <div>
      {(isShort ? outcomes : outcomes.slice(0, SHORT_LIST)).map((outcome) => (
        <OutcomeRow key={outcome.key} outcome={outcome} onOpen={onOpen} />
      ))}
      {isShort ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-3 text-muted-foreground phone:h-11"
          onClick={() => setExpanded(true)}
        >
          {t("conversation.import.showAllOutcomes", "Show all {{count}}", {
            count: outcomes.length,
          })}
        </Button>
      )}
    </div>
  );
}

function OutcomeRow({
  outcome: { provider, title, featureId, reason },
  onOpen,
}: {
  outcome: Outcome;
  onOpen?: (featureId: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const agent = useProviderMetadata(provider)?.label ?? provider;
  return (
    <div className="flex h-9 items-center gap-3 phone:h-11">
      <ProviderIcon providerId={provider} alt={agent} className="size-4 shrink-0 rounded-sm" />
      <span className="min-w-0 flex-1 truncate text-[13px]" title={title}>
        {title}
      </span>
      {reason ? (
        <span className="shrink-0 text-xs text-muted-foreground">{skipReasonLabel(reason, t)}</span>
      ) : null}
      {featureId !== null && onOpen ? (
        <Button
          variant="ghost"
          size="xs"
          className="phone:h-11 phone:px-3"
          aria-label={t("conversation.import.openConversation", "Open “{{title}}”", { title })}
          onClick={() => onOpen(featureId)}
        >
          {t("conversation.import.open", "Open")}
        </Button>
      ) : null}
    </div>
  );
}

function skipReasonLabel(reason: SkipReason, t: UiTranslator): string {
  switch (reason) {
    case "already_imported":
      return t("conversation.import.alreadyImported", "Already imported");
    case "empty":
      return t("conversation.import.skipped.empty", "Empty conversation");
    case "not_found":
      return t("conversation.import.skipped.notFound", "No longer there");
    case "worktree_missing":
      return t("conversation.import.skipped.worktreeMissing", "Its worktree no longer exists");
    case "parse_error":
      return t("conversation.import.skipped.unreadable", "Couldn't be read");
    case "db_error":
      return t("conversation.import.skipped.notSaved", "Couldn't be saved");
  }
}
