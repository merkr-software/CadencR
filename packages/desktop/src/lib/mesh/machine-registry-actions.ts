import { reduceMachineStatus, type MachineEvent } from "@/lib/mesh/machine-state";
import {
  useMachineRegistryStore,
  type MachineSnapshot,
  type RegistryMachine,
} from "@/stores/machine-registry-store";

/** Apply a connection event to one machine; a no-op leaves the store untouched. */
export function dispatchMachineEvent(nodeId: string, event: MachineEvent): void {
  useMachineRegistryStore.setState((state) => {
    const machine = state.machines[nodeId];
    if (!machine) return state;
    const next = reduceMachineStatus(
      { connection: machine.connection, problem: machine.problem },
      event,
    );
    if (next.connection === machine.connection && next.problem === machine.problem) return state;
    return { machines: { ...state.machines, [nodeId]: { ...machine, ...next } } };
  });
}

export function setMachineSnapshot(nodeId: string, snapshot: MachineSnapshot): void {
  useMachineRegistryStore.setState((state) => ({
    snapshots: { ...state.snapshots, [nodeId]: snapshot },
  }));
}

export function readSnapshot(nodeId: string): MachineSnapshot | undefined {
  return useMachineRegistryStore.getState().snapshots[nodeId];
}

export function readMachine(nodeId: string): RegistryMachine | undefined {
  return useMachineRegistryStore.getState().machines[nodeId];
}
