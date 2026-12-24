import type { ReactElement } from "react";
import { Loader2Icon } from "lucide-react";

import {
  usePluginPageProcesses,
  usePluginPageStopProcess,
  type PluginPageProcess,
} from "@/api/generated";
import {
  ActivitySection,
  OutputLog,
  StopButton,
} from "@/components/plugin-tabs/PluginTabActivitySections";
import { isLiveProcess, refreshPageProcesses } from "@/hooks/usePluginPageProcesses";
import type { PluginPageSummary } from "@/hooks/usePluginPages";
import { apiErrorMessage, toastError } from "@/lib/api-errors";
import { formatAgo } from "@/lib/date-utils";
import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/** Its output moves without an event; a start, a stop or an end has one. */
const REFRESH_MS = 2000;

/**
 * The commands the page left running (docs/CUSTOM_TABS.md §11.5) and those that
 * recently ended, each with its last output. Stop is the user's, whatever the
 * page thinks of it.
 */
export function PluginPageProcesses({ summary }: { summary: PluginPageSummary }): ReactElement {
  const { t } = useUiTranslation();
  const processes = usePluginPageProcesses(summary.id, {
    query: {
      // The sidebar's count reads the same list, and only when a process starts
      // or ends: what it cached may lack the latest output.
      staleTime: 0,
      // What ended writes no more; a failed read may hide what started since.
      refetchInterval: ({ state }) =>
        state.status === "success" && !state.data?.some(isLiveProcess) ? false : REFRESH_MS,
    },
  });
  const stop = usePluginPageStopProcess({
    mutation: {
      onSettled: () => refreshPageProcesses(summary.id),
      onError: (error) =>
        toastError(
          error,
          translateUi("customPages.processes.stopError", "The command could not be stopped"),
        ),
    },
  });
  return (
    <ActivitySection title={t("customPages.processes.title", "In the background")}>
      {processes.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {apiErrorMessage(
            processes.error,
            t("customPages.processes.loadError", "What is running could not be loaded"),
          )}
        </p>
      ) : null}
      {processes.isPending ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
          {t("customPages.processes.loading", "Loading what is running…")}
        </p>
      ) : processes.data?.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("customPages.processes.empty", "This page keeps nothing running.")}
        </p>
      ) : processes.data ? (
        <ul
          className="divide-y divide-border/60 rounded-md border border-border"
          aria-label={t("customPages.processes.title", "In the background")}
        >
          {processes.data.map((process) => (
            <ProcessRow
              key={process.id}
              process={process}
              onStop={() => stop.mutate({ id: summary.id, processId: process.id })}
              requested={stop.isPending && stop.variables.processId === process.id}
            />
          ))}
        </ul>
      ) : null}
    </ActivitySection>
  );
}

function ProcessRow({
  process,
  onStop,
  requested,
}: {
  process: PluginPageProcess;
  onStop: () => void;
  requested: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const line = [process.program, ...process.args].join(" ");
  const live = isLiveProcess(process);
  const failed = Boolean(process.exit_code) || process.end_reason === "stop_failed";
  const stopping = requested || process.state === "stopping";
  return (
    <li className="space-y-1.5 px-3 py-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="font-mono text-[11.5px] text-foreground [overflow-wrap:anywhere]">{line}</p>
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {live ? <LiveDot /> : null}
            <span className={cn(failed ? "text-[var(--acc-red)]" : null)}>
              {processHeadline(process, t)}
            </span>
          </p>
        </div>
        {live ? (
          <StopButton
            stopping={stopping}
            onStop={onStop}
            label={t("customPages.processes.stopNamed", "Stop {{command}}", { command: line })}
          >
            {t("customTabs.activity.stop", "Stop")}
          </StopButton>
        ) : null}
      </div>
      <OutputLog
        label={t("customPages.processes.output", "Output of {{command}}", { command: line })}
        lines={process.output}
      />
    </li>
  );
}

/** A command the page keeps running is up. Always paired with text. */
export function LiveDot(): ReactElement {
  return (
    <span
      aria-hidden
      className="inline-block size-1.5 shrink-0 rounded-full bg-[var(--acc-green)]"
    />
  );
}

function processHeadline(process: PluginPageProcess, t: UiTranslator): string {
  if (process.state === "stopping") return t("customPages.processes.stopping", "Stopping…");
  if (process.state === "running")
    return t("customPages.processes.running", "Running as process {{pid}}, started {{since}}", {
      pid: process.pid,
      since: formatAgo(process.started_at),
    });
  const since = formatAgo(process.ended_at);
  switch (process.end_reason) {
    case "stopped_by_user":
      return t("customPages.processes.stoppedByUser", "Stopped by you {{since}}", { since });
    case "stopped_by_page":
      return t("customPages.processes.stoppedByPage", "Stopped by the page {{since}}", { since });
    case "revoked":
      return t(
        "customPages.processes.revoked",
        "Stopped {{since}}: the page was turned off or its permissions changed",
        { since },
      );
    case "quit":
      return t("customPages.processes.quit", "Stopped {{since}}: Cadencr quit", { since });
    case "stop_failed":
      return t(
        "customPages.processes.stopFailed",
        "Ended {{since}}, but part of it could not be stopped and may still run (process {{pid}})",
        { since, pid: process.pid },
      );
    default:
      return process.exit_code == null
        ? t("customPages.processes.endedBySignal", "Ended {{since}} by a signal", { since })
        : t("customPages.processes.exited", "Ended {{since}}, exit code {{code}}", {
            since,
            code: process.exit_code,
          });
  }
}
