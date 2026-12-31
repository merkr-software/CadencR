import { memo, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { WorktreeChipProps } from "@/components/agent-session/WorktreeChip";
import { LaunchManifest } from "@/components/composer/LaunchManifest";
import { LaunchMachinePicker } from "./LaunchMachinePicker";
import { LaunchMachineStatus } from "./LaunchMachineStatus";
import { useLaunchMachines } from "./useLaunchMachines";

/**
 * The first prompt's launch sentence with its machine: "Runs on [machine] in
 * [New worktree] …" once other machines are paired, and the start on another
 * machine below it. Without paired machines, the plain sentence.
 */
export const MachineLaunchManifest = memo(function MachineLaunchManifest(
  props: WorktreeChipProps & {
    featureId: number | undefined;
    providerId: string | null;
    projectPicker?: ReactNode;
  },
): ReactElement {
  const { featureId, providerId, ...chip } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const machines = useLaunchMachines(
    featureId ?? 0,
    chip.worktreeProjectId ?? 0,
    providerId,
    menuOpen,
  );
  const slots = useMemo(
    () =>
      featureId === undefined || !machines.available
        ? null
        : {
            picker: (
              <LaunchMachinePicker
                featureId={featureId}
                machines={machines}
                onOpenChange={setMenuOpen}
              />
            ),
            status: <LaunchMachineStatus featureId={featureId} machines={machines} />,
          },
    [featureId, machines],
  );
  if (!slots) return <LaunchManifest {...chip} />;
  return <LaunchManifest {...chip} machinePicker={slots.picker} machineStatus={slots.status} />;
});
