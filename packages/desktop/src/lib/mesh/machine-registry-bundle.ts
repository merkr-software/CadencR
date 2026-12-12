import { shallow } from "zustand/shallow";
import type { BundleMachineEntry, DeviceBundleData } from "@/lib/mesh/device-bundle";
import { machineBaseUrl } from "@/lib/mesh/machine-client";
import { INITIAL_MACHINE_STATUS, reduceMachineStatus } from "@/lib/mesh/machine-state";
import type { RegistryMachine } from "@/stores/machine-registry-store";

/** The base URLs a machine can be called at, from its advertised URLs, in its order. */
export function usableBaseUrls(urls: readonly string[]): string[] {
  return urls.map(machineBaseUrl).filter((url): url is string => url !== null);
}

/**
 * The URL to call a machine at: the one already in use while the bundle still
 * lists it, else the first usable one the machine advertises.
 */
export function pickBaseUrl(urls: readonly string[], current: string | null): string | null {
  const usable = usableBaseUrls(urls);
  if (current !== null && usable.includes(current)) return current;
  return usable[0] ?? null;
}

function registryMachine(
  entry: BundleMachineEntry,
  previous: RegistryMachine | undefined,
): RegistryMachine {
  const status = reduceMachineStatus(
    previous
      ? { connection: previous.connection, problem: previous.problem }
      : INITIAL_MACHINE_STATUS,
    {
      type: "bundle",
      reach: {
        online: entry.online,
        urls: entry.urls,
        hasToken: entry.is_self || Boolean(entry.device_token),
        error: entry.error ? { code: entry.error.code, message: entry.error.message } : null,
      },
    },
  );
  const next: RegistryMachine = {
    nodeId: entry.node_id,
    name: entry.name,
    isSelf: entry.is_self,
    bundleOnline: entry.online,
    urls: entry.urls,
    fingerprint: entry.fingerprint ?? null,
    connection: entry.is_self ? "online" : status.connection,
    problem: entry.is_self ? null : status.problem,
    baseUrl: entry.is_self ? null : pickBaseUrl(entry.urls, previous?.baseUrl ?? null),
  };
  // Unchanged keeps its identity: a bundle reload re-renders only what moved.
  return previous && sameMachine(previous, next) ? previous : next;
}

function sameMachine(a: RegistryMachine, b: RegistryMachine): boolean {
  return (
    a.name === b.name &&
    a.isSelf === b.isSelf &&
    a.bundleOnline === b.bundleOnline &&
    a.fingerprint === b.fingerprint &&
    a.connection === b.connection &&
    a.problem?.code === b.problem?.code &&
    a.problem?.message === b.problem?.message &&
    a.baseUrl === b.baseUrl &&
    a.urls.length === b.urls.length &&
    a.urls.every((url, index) => url === b.urls[index])
  );
}

/** The registry's machines after a bundle, each keeping what it already knew of its connection. */
export function buildRegistryMachines(
  bundle: DeviceBundleData,
  previous: Readonly<Record<string, RegistryMachine>>,
): { machines: Record<string, RegistryMachine>; peerIds: string[]; selfId: string | null } {
  const machines: Record<string, RegistryMachine> = {};
  const peerIds: string[] = [];
  let selfId: string | null = null;
  for (const entry of bundle.machines) {
    machines[entry.node_id] = registryMachine(entry, previous[entry.node_id]);
    if (entry.is_self) selfId = entry.node_id;
    else peerIds.push(entry.node_id);
  }
  return { machines, peerIds, selfId };
}

/** `next`, or `previous` when it holds the very same entries: unchanged readers stay asleep. */
export function keepIfSame<T extends object>(previous: T, next: T): T {
  return shallow(previous, next) ? previous : next;
}
