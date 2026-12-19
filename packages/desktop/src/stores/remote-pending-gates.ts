import { useSyncExternalStore } from "react";
import { isMachineReachable } from "@/lib/mesh/machine-state";
import { remoteRowId } from "@/lib/mesh/remote-row-ids";
import { useMachineRegistryStore, type RegistryMachine } from "@/stores/machine-registry-store";
import type { MachineSnapshot } from "@/stores/machine-registry-store";
import { usePendingGatePopoverStore } from "@/stores/pending-gate-popover-store";
import { useRemoteStatusStore } from "@/stores/remote-status-store";
import type { SessionStatusEntry } from "@/stores/session-status-store";

/** Another machine's conversation that awaits the user, as its sidebar row knows it. */
export interface RemotePendingGate {
  /** The row's handle (`remoteRowId`): what the quick reply and its queue key on. */
  rowId: number;
  /** When its gate opened, on that machine's clock (0 when it didn't say). */
  waitingSinceMs: number;
}

interface RemoteGateSources {
  byMachine: Readonly<Record<string, { bySession: Readonly<Record<number, SessionStatusEntry>> }>>;
  machines: Readonly<Record<string, RegistryMachine>>;
  snapshots: Readonly<Record<string, MachineSnapshot>>;
}

/**
 * The other machines' conversations awaiting the user, newest first: only
 * those a reachable machine lists (a row shows them) and whose request a
 * quick reply can answer (`skipRequestIds`: plans).
 */
export function remotePendingGates(
  { byMachine, machines, snapshots }: RemoteGateSources,
  skipRequestIds: ReadonlySet<string>,
): RemotePendingGate[] {
  const gates: RemotePendingGate[] = [];
  for (const [nodeId, book] of Object.entries(byMachine)) {
    const machine = machines[nodeId];
    if (!machine || !isMachineReachable(machine.connection)) continue;
    const uuidById = new Map(
      (snapshots[nodeId]?.features ?? []).map((feature) => [feature.id, feature.uuid]),
    );
    const seen = new Set<number>();
    for (const entry of Object.values(book.bySession)) {
      if (entry.status !== "question") continue;
      if (entry.requestId && skipRequestIds.has(entry.requestId)) continue;
      const uuid = uuidById.get(entry.featureId);
      if (!uuid) continue;
      const rowId = remoteRowId(uuid);
      if (seen.has(rowId)) continue;
      seen.add(rowId);
      gates.push({ rowId, waitingSinceMs: entry.waitingSinceMs ?? 0 });
    }
  }
  return gates.sort((a, b) => b.waitingSinceMs - a.waitingSinceMs || a.rowId - b.rowId);
}

const NO_GATES: readonly RemotePendingGate[] = [];

function sameGates(a: readonly RemotePendingGate[], b: readonly RemotePendingGate[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (gate, index) =>
        gate.rowId === b[index]?.rowId && gate.waitingSinceMs === b[index]?.waitingSinceMs,
    )
  );
}

interface GatesSnapshot {
  inputs: readonly unknown[];
  gates: readonly RemotePendingGate[];
}

let snapshot: GatesSnapshot = { inputs: [], gates: NO_GATES };

/**
 * One list for every reader, computed once per change of its sources and kept
 * as long as its content holds: a turn starting elsewhere re-renders nobody.
 */
function currentRemoteGates(): readonly RemotePendingGate[] {
  const { byMachine } = useRemoteStatusStore.getState();
  const { machines, snapshots } = useMachineRegistryStore.getState();
  const { planRequestIds } = usePendingGatePopoverStore.getState();
  const inputs = [byMachine, machines, snapshots, planRequestIds];
  if (inputs.every((input, index) => input === snapshot.inputs[index])) return snapshot.gates;
  const next = remotePendingGates({ byMachine, machines, snapshots }, planRequestIds);
  const gates = sameGates(snapshot.gates, next) ? snapshot.gates : next.length ? next : NO_GATES;
  snapshot = { inputs, gates };
  return gates;
}

function subscribeToSources(onChange: () => void): () => void {
  const unsubscribe = [
    useRemoteStatusStore.subscribe(onChange),
    useMachineRegistryStore.subscribe(onChange),
    usePendingGatePopoverStore.subscribe(onChange),
  ];
  return () => {
    for (const stop of unsubscribe) stop();
  };
}

/**
 * The other machines' conversations a quick reply can answer, newest first.
 * Changes with their status books, their lists and the plans marked so far;
 * the same array while its content holds.
 */
export function useRemotePendingGates(): readonly RemotePendingGate[] {
  return useSyncExternalStore(subscribeToSources, currentRemoteGates);
}
