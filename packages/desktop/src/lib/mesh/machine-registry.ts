import { translateUi } from "@/lib/i18n/ui";
import { apiErrorMessage } from "@/lib/api-errors";
import { desktopBridge } from "@/lib/desktop-bridge";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { fetchDeviceBundle, type DeviceBundleData } from "@/lib/mesh/device-bundle";
import { MachineLink } from "@/lib/mesh/machine-link";
import type { MachineClient } from "@/lib/mesh/machine-client";
import { dispatchMachineEvent } from "@/lib/mesh/machine-registry-actions";
import { buildRegistryMachines, peerPins } from "@/lib/mesh/machine-registry-bundle";
import {
  cachedSnapshotNodeIds,
  dropCachedSnapshot,
  readCachedSnapshot,
} from "@/lib/mesh/snapshot-cache";
import {
  useMachineRegistryStore,
  type MachineSnapshot,
  type RegistryMachine,
} from "@/stores/machine-registry-store";
import { dropRemoteStatus } from "@/stores/remote-status-store";

/** A burst of `mesh_nodes_changed` (a sync round touches every machine) costs one bundle read. */
const BUNDLE_RELOAD_DEBOUNCE_MS = 500;
/** A machine that keeps refusing its token is asked for a new one at most this often. */
const TOKEN_REFRESH_MIN_INTERVAL_MS = 30_000;

const links = new Map<string, MachineLink>();
const lastTokenRefreshAt = new Map<string, number>();
let started = false;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
let loading: Promise<void> | null = null;
let reloadAgain = false;
let bundleGeneration = 0;

/**
 * Start following the mesh: read this device's bundle, then keep a link to
 * every other machine. Idempotent; the returned stop closes every link.
 * This machine keeps using the local client (`api/client.ts`) untouched.
 */
export function startMachineRegistry(): () => void {
  if (!started) {
    started = true;
    void reloadDeviceBundle();
  }
  return stopMachineRegistry;
}

function stopMachineRegistry(): void {
  started = false;
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = null;
  for (const link of links.values()) link.close();
  links.clear();
}

/** The mesh changed (`app/mesh_nodes_changed`), or this client reconnected: read the bundle again. */
export function onMeshNodesChanged(): void {
  if (!started || reloadTimer) return;
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    void reloadDeviceBundle();
  }, BUNDLE_RELOAD_DEBOUNCE_MS);
}

/**
 * Another machine's API client, for reads and (from p2b) actions on its
 * conversations; null for this machine (use the local client) and for a
 * machine this client holds no token for.
 */
export function getMachineClient(nodeId: string): MachineClient | null {
  return links.get(nodeId)?.client ?? null;
}

/** Another machine's client, or an error saying it cannot be reached now. */
export function requireMachineClient(nodeId: string): MachineClient {
  const client = getMachineClient(nodeId);
  if (client) return client;
  throw new Error(
    translateUi("mesh.session.machineUnavailable", "This conversation's machine is not reachable."),
  );
}

/** Read a machine's lists now (it just changed there: a conversation was created). */
export function refreshMachineSnapshot(nodeId: string): void {
  links.get(nodeId)?.scheduleSnapshot(0);
}

/** Try a machine again now (after accepting its certificate, or from its offline notice). */
export function retryMachine(nodeId: string): void {
  const link = links.get(nodeId);
  if (!link) {
    void reloadDeviceBundle();
    return;
  }
  dispatchMachineEvent(nodeId, { type: "retrying" });
  link.reconnect();
  link.scheduleSnapshot(0);
}

/** Read the bundle (asking `refresh` for a new token) and apply it; concurrent calls share one read. */
export async function reloadDeviceBundle(refresh?: string): Promise<void> {
  if (loading && !refresh) {
    reloadAgain = true;
    return loading;
  }
  const store = useMachineRegistryStore;
  if (store.getState().bundle === "idle") store.setState({ bundle: "loading" });
  // A refresh may overlap a read in flight: only the latest read applies.
  const generation = ++bundleGeneration;
  const current = (async () => {
    try {
      const bundle = await fetchDeviceBundle(refresh);
      const isLatest = (): boolean => generation === bundleGeneration;
      // A newer read may predate what this one provisioned (a new token): read again after it.
      if (!isLatest()) reloadAgain = true;
      else await applyBundle(bundle, isLatest);
    } catch (error) {
      if (generation !== bundleGeneration) return;
      store.setState({
        bundle: "failed",
        bundleProblem: apiErrorMessage(
          error,
          translateUi("mesh.registry.bundleFailed", "Couldn't load your other machines"),
        ),
      });
    }
  })();
  loading = current;
  try {
    await current;
  } finally {
    if (loading === current) loading = null;
    // The last read out asks for the one that was wanted meanwhile.
    if (loading === null && reloadAgain) {
      reloadAgain = false;
      void reloadDeviceBundle();
    }
  }
}

function requestTokenRefresh(nodeId: string): void {
  const now = Date.now();
  if (now - (lastTokenRefreshAt.get(nodeId) ?? 0) < TOKEN_REFRESH_MIN_INTERVAL_MS) return;
  lastTokenRefreshAt.set(nodeId, now);
  void reloadDeviceBundle(nodeId);
}

async function applyBundle(bundle: DeviceBundleData, isLatest: () => boolean): Promise<void> {
  const browser = isBrowserRemote();
  if (!browser) {
    // The desktop app pins each machine's certificate before calling it.
    const pinned = buildRegistryMachines(bundle, useMachineRegistryStore.getState().machines);
    await desktopBridge.setMeshPeerPins(peerPins(pinned.machines, pinned.peerIds));
  }
  // Stopped meanwhile (nothing may open links any more), or a newer read applies instead.
  if (!started || !isLatest()) return;
  // Read the store after the await: a machine may have answered meanwhile.
  const previous = useMachineRegistryStore.getState();
  const { machines, peerIds, selfId } = buildRegistryMachines(bundle, previous.machines);
  const snapshots = keptSnapshots(previous.snapshots, peerIds);
  useMachineRegistryStore.setState({
    bundle: "ready",
    bundleProblem: null,
    deviceUuid: bundle.device_uuid,
    machines,
    peerIds,
    selfId,
    snapshots,
  });
  forgetDepartedMachines(new Set(peerIds));
  for (const nodeId of peerIds) {
    const entry = bundle.machines.find((machine) => machine.node_id === nodeId);
    syncLink(machines[nodeId], entry?.device_token ?? null, browser);
  }
}

/** Snapshots of the machines still paired: in memory, else this device's cache. */
function keptSnapshots(
  current: Readonly<Record<string, MachineSnapshot>>,
  peerIds: readonly string[],
): Record<string, MachineSnapshot> {
  const kept: Record<string, MachineSnapshot> = {};
  for (const nodeId of peerIds) {
    const snapshot = current[nodeId] ?? readCachedSnapshot(nodeId);
    if (snapshot) kept[nodeId] = snapshot;
  }
  return kept;
}

function forgetDepartedMachines(paired: ReadonlySet<string>): void {
  for (const [nodeId, link] of links) {
    if (paired.has(nodeId)) continue;
    link.close();
    links.delete(nodeId);
    dropRemoteStatus(nodeId);
  }
  for (const nodeId of cachedSnapshotNodeIds()) {
    if (!paired.has(nodeId)) dropCachedSnapshot(nodeId);
  }
}

/** Open, keep, replace or close the link to one machine after the bundle described it. */
function syncLink(machine: RegistryMachine, token: string | null, browser: boolean): void {
  const existing = links.get(machine.nodeId);
  const baseUrl = machine.baseUrl;
  const usable = baseUrl !== null && token !== null && machine.connection !== "error";
  if (existing && (!usable || existing.baseUrl !== baseUrl || existing.token !== token)) {
    existing.close();
    links.delete(machine.nodeId);
  }
  if (!usable) return;
  const current = links.get(machine.nodeId);
  if (current) {
    // The mesh hears it again while this client gave up: try now.
    if (machine.bundleOnline && !current.isSocketLive()) current.reconnect();
    // The bundle reset what a request had learned (revoked, an error): ask again.
    if (machine.connection !== "online") current.scheduleSnapshot(0);
    return;
  }
  const link = new MachineLink({
    nodeId: machine.nodeId,
    baseUrl,
    token,
    browser,
    onAuthRejected: requestTokenRefresh,
  });
  links.set(machine.nodeId, link);
  // Even a machine the mesh calls offline is tried: its socket backs off on its own.
  link.start();
}
