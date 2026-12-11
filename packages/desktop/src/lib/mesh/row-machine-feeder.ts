import type { RowMachine } from "@/lib/row-machine";
import { isMachineReachable } from "@/lib/mesh/machine-state";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { rowMachineKey, useRowMachineStore } from "@/stores/row-machine-store";

type RegistryState = ReturnType<typeof useMachineRegistryStore.getState>;

function selfMachine(state: RegistryState): RowMachine | null {
  const self = state.selfId ? state.machines[state.selfId] : undefined;
  return self ? { id: self.nodeId, name: self.name, isSelf: true, online: true } : null;
}

/** Where each of the other machines' conversations runs, by `rowMachineKey`. */
export function rowMachinesFromRegistry(state: RegistryState): Map<string, RowMachine> {
  const machines = new Map<string, RowMachine>();
  for (const nodeId of state.peerIds) {
    const machine = state.machines[nodeId];
    const snapshot = state.snapshots[nodeId];
    if (!machine || !snapshot) continue;
    const row: RowMachine = {
      id: nodeId,
      name: machine.name,
      isSelf: false,
      online: isMachineReachable(machine.connection),
    };
    for (const feature of snapshot.features) machines.set(rowMachineKey(feature), row);
  }
  return machines;
}

function sameRowMachine(a: RowMachine | undefined, b: RowMachine | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.id === b.id &&
      a.name === b.name &&
      a.isSelf === b.isSelf &&
      a.online === b.online)
  );
}

function sameMachines(a: ReadonlyMap<string, RowMachine>, b: ReadonlyMap<string, RowMachine>) {
  if (a.size !== b.size) return false;
  for (const [key, machine] of a) if (!sameRowMachine(machine, b.get(key))) return false;
  return true;
}

function publish(state: RegistryState): void {
  const current = useRowMachineStore.getState();
  const self = selfMachine(state);
  const machines = rowMachinesFromRegistry(state);
  const selfChanged = !sameRowMachine(self ?? undefined, current.self ?? undefined);
  const machinesChanged = !sameMachines(machines, current.machines);
  if (!selfChanged && !machinesChanged) return;
  // A new map only when an entry changed: the machine lens regroups on each one.
  useRowMachineStore.setState({
    self: selfChanged ? self : current.self,
    machines: machinesChanged ? machines : current.machines,
  });
}

/**
 * Feed the sidebar's machine seam (`useRowMachineStore`) from the machine
 * registry: this machine's name, and the machine of every conversation
 * another machine showed. Returns the unsubscribe.
 */
export function startRowMachineFeeder(): () => void {
  publish(useMachineRegistryStore.getState());
  return useMachineRegistryStore.subscribe((state, previous) => {
    if (
      state.machines !== previous.machines ||
      state.snapshots !== previous.snapshots ||
      state.selfId !== previous.selfId
    ) {
      publish(state);
    }
  });
}
