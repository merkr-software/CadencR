import { useEffect } from "react";
import { onMeshNodesChanged, startMachineRegistry } from "@/lib/mesh/machine-registry";
import { startRowMachineFeeder } from "@/lib/mesh/row-machine-feeder";
import { useSessionStatusStore } from "@/stores/session-status-store";

/**
 * Follow the mesh for the app's lifetime: the machine registry and the
 * sidebar's machine seam. Each reconnect of this machine's app socket reads
 * the bundle again, as a `mesh_nodes_changed` sent meanwhile was missed.
 */
export function useMachineRegistryLifecycle(): void {
  useEffect(() => {
    const stopFeeder = startRowMachineFeeder();
    const stopRegistry = startMachineRegistry();
    return () => {
      stopRegistry();
      stopFeeder();
    };
  }, []);
  const connectionEpoch = useSessionStatusStore((state) => state.connectionEpoch);
  useEffect(() => {
    if (connectionEpoch > 1) onMeshNodesChanged();
  }, [connectionEpoch]);
}
