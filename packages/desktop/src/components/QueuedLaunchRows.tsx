import { memo, useEffect, useMemo, useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Clock, Loader2, RotateCw, X } from "lucide-react";
import {
  getListLaunchesQueryKey,
  useCancelLaunch,
  useListLaunches,
  useRetryLaunch,
  type QueuedLaunch,
} from "@/api/generated";
import { FeatureHierarchyGutter } from "@/components/FeatureHierarchyGutter";
import { Button } from "@/components/ui/button";
import { useRemoteSidebar } from "@/hooks/useRemoteSidebar";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { refreshMachineSnapshot } from "@/lib/mesh/machine-registry";
import {
  canCancelLaunch,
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
  const paired = useMachineRegistryStore((state) => state.peerIds.length > 0);
  const { data } = useListLaunches({
    query: {
      enabled: paired,
      staleTime: QUEUE_STALE_MS,
    },
  });
  const now = useDeliveredExpiryClock(data);
  const { all } = useRemoteSidebar();
  const delivered = hasDelivered(data);
  // Only a delivered launch looks for its conversation among the remote rows.
  const remoteUuids = useMemo(
    () => (delivered ? new Set(all.map((row) => row.uuid)) : NO_UUIDS),
    [delivered, all],
  );
  const rows = useMemo(
    () => pendingLaunchRows(data, projectId, remoteUuids, now),
    [data, projectId, remoteUuids, now],
  );
  if (rows.length === 0) return null;
  return (
    <div data-queued-launches className="flex flex-col gap-0.5">
      {rows.map((launch) => (
        <QueuedLaunchRow key={launch.uuid} launch={launch} />
      ))}
    </div>
  );
});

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
            failed ? "line-clamp-2 text-(--acc-red)" : "truncate",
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
      return t("mesh.queue.delivered", "Started on {{machine}}", { machine });
    default:
      return launch.schedule_id != null
        ? t("mesh.queue.waitingScheduled", "Scheduled run waiting for {{machine}}", { machine })
        : t("mesh.queue.waiting", "Waiting for {{machine}}", { machine });
  }
}

const ACTION = "shrink-0 text-muted-foreground hover:text-foreground phone:hit-area";

function LaunchActions({ launch, machine }: { launch: QueuedLaunch; machine: string }) {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const settle = {
    onSettled: () => queryClient.invalidateQueries({ queryKey: getListLaunchesQueryKey() }),
  };
  const cancel = useCancelLaunch({
    mutation: {
      ...settle,
      onError: (error) => toastError(error, t("mesh.queue.cancelFailed", "Couldn't cancel it")),
    },
  });
  const retry = useRetryLaunch({
    mutation: {
      ...settle,
      onError: (error) => toastError(error, t("mesh.queue.retryFailed", "Couldn't retry it")),
    },
  });
  const busy = cancel.isPending || retry.isPending;
  return (
    <span className="flex h-6 shrink-0 items-center gap-0.5">
      {launch.state === "failed" ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className={ACTION}
          disabled={busy}
          onClick={() => retry.mutate({ uuid: launch.uuid })}
          aria-label={t("mesh.queue.retry", "Retry on {{machine}}", { machine })}
          title={t("mesh.queue.retry", "Retry on {{machine}}", { machine })}
        >
          {retry.isPending ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <RotateCw className="size-3" aria-hidden />
          )}
        </Button>
      ) : null}
      {canCancelLaunch(launch) ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className={ACTION}
          disabled={busy}
          onClick={() => cancel.mutate({ uuid: launch.uuid })}
          aria-label={t("mesh.queue.cancel", "Cancel the launch on {{machine}}", { machine })}
          title={t("mesh.queue.cancel", "Cancel the launch on {{machine}}", { machine })}
        >
          {cancel.isPending ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <X className="size-3" aria-hidden />
          )}
        </Button>
      ) : null}
    </span>
  );
}
