import { machineDisplayName, type RegistryMachine } from "@/stores/machine-registry-store";

/** `target.node` letting placement choose at each run. */
export const AUTO_NODE = "auto";

/** The select's value for this machine (`target.node` null): a select item cannot be empty. */
export const THIS_MACHINE = "this";

export interface ScheduleMachineOption {
  value: string;
  name: string;
  offline: boolean;
}

/** The machines a schedule can target, paired ones in the registry's order; an unpaired target stays listed. */
export function scheduleMachineOptions(
  peerIds: readonly string[],
  machines: Readonly<Record<string, RegistryMachine>>,
  current: string | null | undefined,
): ScheduleMachineOption[] {
  const options = peerIds.map((nodeId) => ({
    value: nodeId,
    name: machineDisplayName({ machines }, nodeId),
    offline: machines[nodeId]?.connection === "offline",
  }));
  if (current && current !== AUTO_NODE && !peerIds.includes(current)) {
    options.push({ value: current, name: current, offline: true });
  }
  return options;
}

/** The target's machine as the list names it, or null for this machine. */
export function scheduleMachineName(
  node: string | null | undefined,
  machines: Readonly<Record<string, RegistryMachine>>,
  autoLabel: string,
): string | null {
  if (!node) return null;
  if (node === AUTO_NODE) return autoLabel;
  return machineDisplayName({ machines }, node);
}
