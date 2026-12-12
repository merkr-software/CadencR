import { memo, useEffect, useMemo, useState, type ReactElement } from "react";
import { AlertTriangle, Clock, Loader2, RotateCw } from "lucide-react";
import { useListLaunches, type QueuedLaunch } from "@/api/generated";
import { FeatureHierarchyGutter } from "@/components/FeatureHierarchyGutter";
import { LaunchActions } from "@/components/QueuedLaunchActions";
import { Button } from "@/components/ui/button";
import { useRemoteSidebar } from "@/hooks/useRemoteSidebar";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { pruneDismissedLaunches, useDismissedLaunchesStore } from "@/lib/mesh/dismissed-launches";
import { refreshMachineSnapshot } from "@/lib/mesh/machine-registry";
import {
  deliveredWithoutPrompt,
  launchTitle,
  nextDeliveredExpiry,
  pendingLaunchRows,
} from "@/lib/mesh/pending-launches";
import { cn } from "@/lib/utils";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";

/** The queue changes through `app/mesh_queue_changed`; this read is the fallback. */
const QUEUE_STALE_MS = 60_000;
const NO_UUIDS: ReadonlySet<string> = new Set();

function hasDelivered(launches: readonly QueuedLaunch[] | undefined): boolean {
  return launches?.some((launch) => launch.state === "delivered") ?? false;
}

/**
 * Under a project, the conversations waiting for another machine of the mesh
 * (`GET /api/mesh/queue`): "Waiting for <machine>" with Cancel, the typed
 * error with Retry and Cancel once failed. A delivered one stands in until
 * that machine's conversation shows among the remote rows.
 */
export const QueuedLaunchRows = memo(function QueuedLaunchRows({
  projectId,
}: {
  projectId: number;
}): ReactElement | null {
  // Read whatever the peers: a launch failed by the last unpair still waits to be dismissed.
  const { data, error, refetch, isFetching } = useListLaunches({
    query: { staleTime: QUEUE_STALE_MS },
  });
  const dismissed = useDismissedLaunchesStore((state) => state.dismissed);
  useEffect(() => {
    if (data) pruneDismissedLaunches(data);
  }, [data]);
  const now = useDeliveredExpiryClock(data);
  const { all } = useRemoteSidebar();
  const delivered = hasDelivered(data);
  // Only a delivered launch looks for its conversation among the remote rows.
  const remoteUuids = useMemo(
    () => (delivered ? new Set(all.map((row) => row.uuid)) : NO_UUIDS),
    [delivered, all],
  );
  const rows = useMemo(
    () => pendingLaunchRows(data, projectId, remoteUuids, now, dismissed),
    [data, projectId, remoteUuids, now, dismissed],
  );
  // Unread, any project may have launches; read before, only those with rows go stale.
  const unreadable = error != null && (data === undefined || rows.length > 0);
  if (rows.length === 0 && !unreadable) return null;
  return (
    <div data-queued-launches className="flex flex-col gap-0.5">
      {rows.map((launch) => (
        <QueuedLaunchRow key={launch.uuid} launch={launch} />
      ))}
      {unreadable ? (
        <QueueReadFailure error={error} retrying={isFetching} onRetry={() => void refetch()} />
      ) : null}
    </div>
  );
});

/** The queue could not be read: its rows may be missing or stale until it is. */
function QueueReadFailure({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = t("mesh.queue.unreadable", "Couldn't read the launches waiting for other machines");
  return (
    <div
      role="alert"
      data-queue-read-failure
      title={apiErrorMessage(error, label)}
      className="sidebar-row relative flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1"
    >
      <FeatureHierarchyGutter depth={0} />
      <AlertTriangle className="size-3.5 shrink-0 text-(--acc-red)" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-[10.5px] text-(--acc-red)">{label}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-muted-foreground hover:text-foreground phone:hit-area"
        disabled={retrying}
        onClick={onRetry}
        aria-label={t("common.retry", "Retry")}
        title={t("common.retry", "Retry")}
      >
        <RotateCw className={cn("size-3", retrying && "animate-spin")} aria-hidden />
      </Button>
    </div>
  );
}

/**
 * The time the rows are read at, moved forward when a delivered launch stops
 * standing in for its conversation, so it leaves without a re-read.
 */
function useDeliveredExpiryClock(launches: readonly QueuedLaunch[] | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const current = Date.now();
    const next = nextDeliveredExpiry(launches, current);
    if (next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), next - current);
    return () => clearTimeout(timer);
  }, [launches, now]);
  return now;
}

function QueuedLaunchRow({ launch }: { launch: QueuedLaunch }): ReactElement {
  const { t } = useUiTranslation();
  const registryName = useMachineRegistryStore((state) =>
    machineDisplayName(state, launch.target_node_id),
  );
  const machine = launch.target_name ?? registryName;
  const delivered = launch.state === "delivered";
  useEffect(() => {
    // Its conversation exists there: read that machine's rows so it replaces this one.
    if (delivered) refreshMachineSnapshot(launch.target_node_id);
  }, [delivered, launch.target_node_id]);
  const failed = launch.state === "failed";
  // Its conversation exists there without the prompt: said in full, as a warning.
  const warned = deliveredWithoutPrompt(launch);
  return (
    <div
      data-queued-launch={launch.uuid}
      data-launch-state={launch.state}
      title={launch.prompt}
      className="sidebar-row relative flex min-w-0 items-start gap-1.5 rounded-md px-1.5 py-1"
    >
      <FeatureHierarchyGutter depth={0} />
      <span className="flex h-6 w-3.5 shrink-0 items-center justify-center">
        <LaunchGlyph launch={launch} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex h-6 min-w-0 items-center text-[13px] text-foreground/70">
          <span className="truncate">{launchTitle(launch)}</span>
        </span>
        <span
          className={cn(
            "min-w-0 text-[10.5px] leading-tight text-muted-foreground",
            failed && "line-clamp-2 text-(--acc-red)",
            warned && "line-clamp-2 text-foreground/80",
            !failed && !warned && "truncate",
          )}
        >
          {launchLine(launch, machine, t)}
        </span>
      </span>
      <LaunchActions launch={launch} machine={machine} />
    </div>
  );
}

function LaunchGlyph({ launch }: { launch: QueuedLaunch }): ReactElement {
  if (deliveredWithoutPrompt(launch))
    return <AlertTriangle className="size-3.5 text-(--acc-yellow)" aria-hidden />;
  switch (launch.state) {
    case "failed":
      return <AlertTriangle className="size-3.5 text-(--acc-red)" aria-hidden />;
    case "delivering":
    case "delivered":
      return <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />;
    default:
      return <Clock className="size-3.5 text-muted-foreground" aria-hidden />;
  }
}

function launchLine(launch: QueuedLaunch, machine: string, t: UiTranslator): string {
  switch (launch.state) {
    case "failed":
      return t("mesh.queue.failed", "Not started on {{machine}}: {{error}}", {
        machine,
        error: launch.last_error?.message ?? launch.last_error?.code ?? "",
      });
    case "delivering":
      return t("mesh.queue.delivering", "Starting on {{machine}}…", { machine });
    case "delivered":
      if (deliveredWithoutPrompt(launch))
        return t(
          "mesh.queue.deliveredWithoutPrompt",
          "Started on {{machine}}, but its prompt did not run: {{error}}",
          { machine, error: launch.last_error?.message ?? launch.last_error?.code ?? "" },
        );
      return t("mesh.queue.delivered", "Started on {{machine}}", { machine });
    default:
      return launch.schedule_id != null
        ? t("mesh.queue.waitingScheduled", "Scheduled run waiting for {{machine}}", { machine })
        : t("mesh.queue.waiting", "Waiting for {{machine}}", { machine });
  }
}
