import { create } from "zustand";
import type { Feature } from "@/api/generated";
import type { RowMachine } from "@/lib/row-machine";

interface RowMachineState {
  /** This machine, once known; null until then (rows name it "This machine"). */
  self: RowMachine | null;
  /**
   * The machine each conversation runs on, by `rowMachineKey`; a conversation
   * missing from it runs on this machine.
   */
  machines: ReadonlyMap<string, RowMachine>;
}

/**
 * The key of a conversation in `machines`, the only place that spells it:
 * feeder and rows both go through it. The conversation's uuid, unique across
 * the mesh: feature ids come from each machine's database and collide.
 */
export function rowMachineKey(feature: Pick<Feature, "uuid">): string {
  return feature.uuid;
}

const NO_MACHINES: ReadonlyMap<string, RowMachine> = new Map();

/**
 * The one seam through which the sidebar learns where each conversation runs.
 * The mesh feeds it (`lib/mesh/row-machine-feeder.ts`): `self` and the
 * conversations of the other machines in `machines`. Rows read it through `useRowMachine`, the
 * machine lens through `useRowMachineResolver`.
 *
 * Contract for the feeder: set a new `machines` map whenever any machine
 * changes (joins, leaves, is renamed, goes on- or offline, a conversation
 * moves), and never mutate one in place. Each row selects only its own entry
 * and compares it field by field, so only the rows whose machine changed
 * re-render — rebuilding every `RowMachine` object is fine. The machine lens
 * subscribes to the whole map and regroups on every new one. `self` names this
 * machine for rows that carry no machine; a `RowMachine` with `isSelf` is this
 * machine too.
 */
export const useRowMachineStore = create<RowMachineState>(() => ({
  self: null,
  machines: NO_MACHINES,
}));
