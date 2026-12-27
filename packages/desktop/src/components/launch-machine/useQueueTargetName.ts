import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import { isQueueTarget } from "@/lib/mesh/launch-destination";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";

/**
 * The machine a new conversation's first prompt is queued for: picked in its
 * composer and offline now (`launchDestination` queues then), else null.
 */
export function useQueueTargetName(featureId: number | undefined): string | null {
  const target = useLaunchMachineStore((state) =>
    featureId === undefined ? undefined : state.targets[featureId],
  );
  const nodeId = target?.kind === "machine" ? target.nodeId : null;
  return useMachineRegistryStore((state) =>
    nodeId !== null && isQueueTarget(state, nodeId) ? machineDisplayName(state, nodeId) : null,
  );
}
