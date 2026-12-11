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
