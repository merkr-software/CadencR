import type { MeshPeerPin } from "@/lib/desktop-bridge-types";
import type { BundleMachineEntry, DeviceBundleData } from "@/lib/mesh/device-bundle";
import { machineBaseUrl } from "@/lib/mesh/machine-client";
import { INITIAL_MACHINE_STATUS, reduceMachineStatus } from "@/lib/mesh/machine-state";
import type { RegistryMachine } from "@/stores/machine-registry-store";

/**
 * The URL to call a machine at: the one already in use while the bundle still
 * lists it, else the first usable one the machine advertises.
 */
export function pickBaseUrl(urls: readonly string[], current: string | null): string | null {
  const usable = urls.map(machineBaseUrl).filter((url): url is string => url !== null);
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

/** The certificates the desktop app may accept: each other machine's URLs, with its fingerprint. */
export function peerPins(
  machines: Readonly<Record<string, RegistryMachine>>,
  peerIds: readonly string[],
): MeshPeerPin[] {
  const pins: MeshPeerPin[] = [];
  for (const nodeId of peerIds) {
    const machine = machines[nodeId];
    if (!machine?.fingerprint) continue;
    for (const url of machine.urls) {
      const origin = machineBaseUrl(url);
      if (origin?.startsWith("https:"))
        pins.push({ url: origin, fingerprint: machine.fingerprint });
    }
  }
  return pins;
}
