import { create } from "zustand";
import type { Feature } from "@/api/generated";
import type { SidebarConfig } from "@/lib/sidebar-config";

/**
 * The machine a sidebar conversation runs on. A row without one (`undefined`)
 * runs on this machine: every conversation does until conversations from other
 * machines join the sidebar.
 */
export interface RowMachine {
  id: string;
  name: string;
  /** This machine, the one the sidebar is shown by. */
  isSelf: boolean;
  /** Reachable now; an offline machine's name is dimmed. */
  online: boolean;
}

export type RowMachineMode = SidebarConfig["machine"];

/** What a row shows of its machine: its name (with the glyph), or the glyph alone. */
export interface RowMachineBadge {
  style: "name" | "icon";
  /** Null: this machine, its name not known yet (the badge says "This machine"). */
  name: string | null;
  isSelf: boolean;
  online: boolean;
}

/** Whether a row's machine is this one: no machine at all counts as this one. */
export function isSelfMachine(machine: RowMachine | undefined): boolean {
  return machine === undefined || machine.isSelf;
}

/**
 * What a row shows of its machine under the "Machine" option. `auto` names
 * only another machine, and not under a machine group's header (the machine
 * lens), which already names it; `name` and `icon` name every row's, this
 * machine's by `selfName` when the row carries none; `hidden` never shows it.
 */
export function rowMachineBadge(
  mode: RowMachineMode,
  machine: RowMachine | undefined,
  selfName: string | undefined,
  underMachineHeader = false,
): RowMachineBadge | null {
  if (mode === "hidden") return null;
  const self = isSelfMachine(machine);
  if (mode === "auto" && (self || underMachineHeader)) return null;
  return {
    style: mode === "icon" ? "icon" : "name",
    name: machine?.name ?? selfName ?? null,
    isSelf: self,
    online: machine?.online ?? true,
  };
}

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
