import { create } from "zustand";
import type { Feature, Project } from "@/api/generated";
import type { MachineConnection, MachineProblem } from "@/lib/mesh/machine-state";

/** One machine of the mesh as this client sees it. */
export interface RegistryMachine {
  nodeId: string;
  name: string;
  /** The machine this client talks to through its own credential (the local service). */
  isSelf: boolean;
  /** The mesh heard from it lately (`online` in the bundle). */
  bundleOnline: boolean;
  urls: readonly string[];
  fingerprint: string | null;
  connection: MachineConnection;
  problem: MachineProblem | null;
  /** The URL this client calls it at; null for this machine and when none is usable. */
  baseUrl: string | null;
}

/** A machine's projects and active conversations, last time it answered. */
export interface MachineSnapshot {
  projects: readonly Project[];
  features: readonly Feature[];
  /** Epoch ms of the answer. */
  fetchedAt: number;
  /** Read from this device's cache, the machine has not answered since. */
  cached: boolean;
}

export type BundleLoad = "idle" | "loading" | "ready" | "failed";

export interface MachineRegistryState {
  bundle: BundleLoad;
  bundleProblem: string | null;
  /** This device's identity on every machine. */
  deviceUuid: string | null;
  machines: Readonly<Record<string, RegistryMachine>>;
  /** Other machines, in the bundle's order. */
  peerIds: readonly string[];
  selfId: string | null;
  snapshots: Readonly<Record<string, MachineSnapshot>>;
}

export const INITIAL_MACHINE_REGISTRY: MachineRegistryState = {
  bundle: "idle",
  bundleProblem: null,
  deviceUuid: null,
  machines: {},
  peerIds: [],
  selfId: null,
  snapshots: {},
};

/**
 * Every machine this client can reach, its connection, and what it last
 * showed of its projects and conversations. Written only by the registry
 * (`lib/mesh/machine-registry.ts`) from service answers and socket events;
 * read through narrow selectors. Clients and
 * sockets live in the registry, outside observable state.
 */
export const useMachineRegistryStore = create<MachineRegistryState>(() => INITIAL_MACHINE_REGISTRY);

/** A machine's name as the user knows it, or its node id while it has none. */
export function machineDisplayName(
  state: Pick<MachineRegistryState, "machines">,
  nodeId: string,
): string {
  return state.machines[nodeId]?.name ?? nodeId;
}
