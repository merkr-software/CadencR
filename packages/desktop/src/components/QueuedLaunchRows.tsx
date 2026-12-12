import { memo, useEffect, useMemo, type ReactElement } from "react";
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
import { useRemoteSidebar } from "@/hooks/useRemoteSidebar";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { refreshMachineSnapshot } from "@/lib/mesh/machine-registry";
import { canCancelLaunch, launchTitle, pendingLaunchRows } from "@/lib/mesh/pending-launches";
import { cn } from "@/lib/utils";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/** The queue changes through `app/mesh_queue_changed`; this read is the fallback. */
const QUEUE_STALE_MS = 60_000;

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
  const { data } = useListLaunches({ query: { enabled: paired, staleTime: QUEUE_STALE_MS } });
  const { all } = useRemoteSidebar();
  const remoteUuids = useMemo(() => new Set(all.map((row) => row.uuid)), [all]);
  const rows = useMemo(
    () => pendingLaunchRows(data, projectId, remoteUuids, Date.now()),
    [data, projectId, remoteUuids],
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

function QueuedLaunchRow({ launch }: { launch: QueuedLaunch }): ReactElement {
  const { t } = useUiTranslation();
  const registryName = useMachineRegistryStore(
    (state) => state.machines[launch.target_node_id]?.name,
  );
  const machine = launch.target_name ?? registryName ?? launch.target_node_id;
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

const ACTION =
  "flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:opacity-40 phone:hit-area";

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
        <button
          type="button"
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
        </button>
      ) : null}
      {canCancelLaunch(launch) ? (
        <button
          type="button"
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
        </button>
      ) : null}
    </span>
  );
}
