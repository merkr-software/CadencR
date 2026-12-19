import { type ReactElement } from "react";
import { MonitorCogIcon, MonitorIcon } from "lucide-react";
import type { Schedule } from "@/api/generated";
import { useUiTranslation } from "@/lib/i18n/ui";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { AUTO_NODE, scheduleMachineName } from "./schedule-machine";

/** The machine a schedule's runs start on, beside its target; nothing for this machine. */
export function ScheduleMachineChip({ schedule }: { schedule: Schedule }): ReactElement | null {
  const { t } = useUiTranslation();
  const node = schedule.target.node;
  const autoLabel = t("mesh.placement.auto", "Auto");
  const name = useMachineRegistryStore((state) =>
    scheduleMachineName(node, state.machines, autoLabel),
  );
  if (name === null) return null;
  const Icon = node === AUTO_NODE ? MonitorCogIcon : MonitorIcon;
  return (
    <span data-schedule-machine-label={node} className="inline-flex min-w-0 items-center gap-1">
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">
        {t("schedule.list.scheduleRow.onMachine", "On {{machine}}", { machine: name })}
      </span>
    </span>
  );
}

/**
 * Why a schedule is paused when it was paused for its machine, else where its
 * last run went on another machine: waiting for it, or started there.
 */
export function ScheduleMachineRunLine({ schedule }: { schedule: Schedule }): ReactElement | null {
  const { t } = useUiTranslation();
  const run = schedule.last_run;
  const runNode = run?.node_id;
  const machine = useMachineRegistryStore((state) =>
    runNode ? machineDisplayName(state, runNode) : null,
  );
  if (!schedule.enabled && schedule.paused_reason) {
    return (
      <p data-schedule-paused-reason className="mt-0.5 text-xs text-(--acc-orange)">
        {schedule.paused_reason}
      </p>
    );
  }
  if (!run || machine === null || run.status !== "sent") return null;
  return (
    <p data-schedule-remote-run className="mt-0.5 text-xs text-muted-foreground/80">
      {run.conversation_uuid
        ? t("schedule.list.scheduleRow.startedOn", "Last run started on {{machine}}", { machine })
        : t("schedule.list.scheduleRow.waitsFor", "Last run waits for {{machine}}", { machine })}
    </p>
  );
}
