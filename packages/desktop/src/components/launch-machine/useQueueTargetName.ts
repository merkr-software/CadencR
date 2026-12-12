import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/**
 * The machine a new conversation's first prompt is queued for: picked in its
 * composer and offline now (`launchDestination` queues then), else null.
 */
export function useQueueTargetName(featureId: number | undefined): string | null {
  const target = useLaunchMachineStore((state) =>
    featureId === undefined ? undefined : state.targets[featureId],
  );
  const nodeId = target?.kind === "machine" ? target.nodeId : null;
  return useMachineRegistryStore((state) => {
    if (nodeId === null || nodeId === state.selfId || !state.peerIds.includes(nodeId)) return null;
    const machine = state.machines[nodeId];
    return machine?.connection === "offline" ? machine.name : null;
  });
}
