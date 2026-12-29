import { type ReactElement } from "react";
import { useGetBranch, type ScheduleTarget } from "@/api/generated";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { retargetScheduleWorktree } from "@/lib/schedules/worktree";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { AUTO_NODE, scheduleMachineOptions, THIS_MACHINE } from "./schedule-machine";
import { Field } from "./ScheduleFormParts";

/**
 * Where a new-conversation schedule runs: this machine, Auto (placement at
 * each run) or a paired machine, offline ones marked (their runs wait for
 * them). Hidden while no other machine is paired, unless the target names one.
 * A worktree base left to this checkout's HEAD is pinned when the runs move
 * elsewhere (the launch line's branch query, shared with it), so the field
 * waits for that branch, as the launch line does.
 */
export function ScheduleMachineField({
  value,
  onChange,
}: {
  value: ScheduleTarget;
  onChange: (next: ScheduleTarget) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const peerIds = useMachineRegistryStore((state) => state.peerIds);
  const machines = useMachineRegistryStore((state) => state.machines);
  const node = value.node ?? null;
  const shown = peerIds.length > 0 || node !== null;
  const projectId = value.project_id ?? null;
  const { data: branch, isLoading } = useGetBranch(
    { project_id: projectId ?? 0 },
    { query: { enabled: shown && projectId !== null } },
  );
  if (!shown) return null;
  const options = scheduleMachineOptions(peerIds, machines, node);
  const selected = options.find((option) => option.value === node);
  return (
    <Field
      label={t("schedules.editor.machine", "Machine")}
      hint={machineHint(t, node, selected?.offline)}
    >
      {/* Moving runs elsewhere pins the base from this branch: not before it is known. */}
      <Select
        disabled={projectId !== null && isLoading}
        value={node ?? THIS_MACHINE}
        onValueChange={(next) =>
          onChange(
            retargetScheduleWorktree(
              {
                ...value,
                node: next === THIS_MACHINE ? null : next,
                // A profile names one of this machine's: another machine runs without it.
                profile: next === THIS_MACHINE ? value.profile : null,
              },
              branch?.branch ?? undefined,
            ),
          )
        }
      >
        <SelectTrigger
          size="sm"
          className="w-full"
          aria-label={t("schedules.editor.machine", "Machine")}
          data-schedule-machine
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={THIS_MACHINE}>
            {t("mesh.launch.thisMachine", "This machine")}
          </SelectItem>
          <SelectItem value={AUTO_NODE}>{t("mesh.placement.auto", "Auto")}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.offline
                ? t("schedules.editor.machineOffline", "{{machine}} (offline)", {
                    machine: option.name,
                  })
                : option.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function machineHint(
  t: UiTranslator,
  node: string | null,
  offline: boolean | undefined,
): string | undefined {
  if (node === null) return undefined;
  if (node === AUTO_NODE) {
    return t(
      "schedules.editor.machineAutoHint",
      "Auto picks a machine that supports the schedule’s agent. The chosen machine supplies its model and profile defaults. With none eligible, the run fails rather than running here.",
    );
  }
  if (offline) {
    return t(
      "schedules.editor.machineOfflineHint",
      "Offline now: a run waits for it here, and a newer run replaces one still waiting.",
    );
  }
  return t(
    "schedules.editor.machineElsewhereHint",
    "Each run starts a conversation there. Runs on another machine can't wait on a command.",
  );
}
