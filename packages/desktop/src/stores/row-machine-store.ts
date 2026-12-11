import { create } from "zustand";
import type { Feature } from "@/api/generated";
import type { RowMachine } from "@/lib/row-machine";

interface RowMachineState {
  /** This machine, once known; null until then (rows name it "This machine"). */
  self: RowMachine | null;
  /** The machine a conversation runs on; `undefined` is this machine. */
  machineOf: (feature: Feature) => RowMachine | undefined;
}

const ON_THIS_MACHINE = (): RowMachine | undefined => undefined;

/**
 * The one seam through which the sidebar learns where each conversation runs.
 * Every conversation runs on this machine until the mesh feeds conversations
 * from other machines: it sets `self` and a `machineOf` that knows them
 * (`useRowMachineStore.setState`). Rows read it through `useRowMachine`, the
 * machine lens through `useRowMachineResolver`.
 *
 * Readers only see a change when `machineOf` is a new function: set a new one
 * whenever any machine changes (joins, leaves, is renamed, goes on- or
 * offline), and keep the same one otherwise, since every row and lens
 * regroups on a new one. `self` names this machine for rows that carry no
 * machine; a `RowMachine` with `isSelf` is this machine too.
 */
export const useRowMachineStore = create<RowMachineState>(() => ({
  self: null,
  machineOf: ON_THIS_MACHINE,
}));
