import { rowMachineKey, useRowMachineStore, type RowMachine } from "@/lib/row-machine";
import { isMachineReachable } from "@/lib/mesh/machine-state";
import { queryClient } from "@/lib/queryClient";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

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

/** What a row reads from its machine until it answers (`UNTIL_ANSWERED`), by its query key. */
const ROW_READS: ReadonlySet<unknown> = new Set(["row-summary", "row-details", "pending-gate"]);

/**
 * A machine that went offline answers nothing any more: its rows stop asking,
 * keep what they last showed, and ask again once it is back.
 */
function stopAskingLostMachines(state: RegistryState, previous: RegistryState): void {
  for (const nodeId of previous.peerIds) {
    const before = previous.machines[nodeId];
    const now = state.machines[nodeId];
    if (!before || !isMachineReachable(before.connection)) continue;
    if (now && isMachineReachable(now.connection)) continue;
    void queryClient.cancelQueries({
      queryKey: ["mesh", nodeId],
      predicate: ({ queryKey }) => ROW_READS.has(queryKey[2]),
    });
  }
}

/**
 * Feed the sidebar's machine seam (`useRowMachineStore`) from the machine
 * registry: this machine's name, and the machine of every conversation
 * another machine showed. Its rows stop asking a machine that goes away.
 * Returns the unsubscribe.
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
    if (state.machines !== previous.machines) stopAskingLostMachines(state, previous);
  });
}
