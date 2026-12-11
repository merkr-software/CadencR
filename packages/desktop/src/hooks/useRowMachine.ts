import { createContext, useCallback, useContext } from "react";
import type { Feature } from "@/api/generated";
import type { RowMachine } from "@/lib/row-machine";
import { useShallow } from "zustand/react/shallow";
import { useSidebarSample } from "@/lib/sidebar-sample-context";
import { rowMachineKey, useRowMachineStore } from "@/stores/row-machine-store";

/**
 * Where conversations run, by conversation: the display options preview's
 * made-up machines while it shows, the live seam (`useRowMachineStore`)
 * everywhere else. `undefined` is this machine. For the machine lens, which
 * regroups whenever any machine changes; a row reads `useRowMachine`.
 */
export function useRowMachineResolver(): (feature: Feature) => RowMachine | undefined {
  const sample = useSidebarSample();
  const machines = useRowMachineStore((state) => state.machines);
  const sampleMachines = sample?.machines;
  return useCallback(
    (feature: Feature) =>
      sampleMachines ? sampleMachines.get(feature.id) : machines.get(rowMachineKey(feature)),
    [machines, sampleMachines],
  );
}

/**
 * The machine a row's conversation runs on; `undefined` is this machine. The
 * row re-renders only when its own machine changes, not when another row's
 * does.
 */
export function useRowMachine(feature: Feature): RowMachine | undefined {
  const sample = useSidebarSample();
  const key = rowMachineKey(feature);
  const live = useRowMachineStore(useShallow((state) => state.machines.get(key)));
  return sample ? sample.machines.get(feature.id) : live;
}

/**
 * True inside the machine lens's list, whose group headers name each machine:
 * rows there leave the name to the header under the `auto` option.
 */
export const MachineHeaderContext = createContext(false);

/** Whether this row sits under a machine group's header. */
export function useUnderMachineHeader(): boolean {
  return useContext(MachineHeaderContext);
}

/** This machine's name, once the mesh knows it (the badge says "This machine" until then). */
export function useSelfMachineName(): string | undefined {
  return useRowMachineStore((state) => state.self?.name);
}
