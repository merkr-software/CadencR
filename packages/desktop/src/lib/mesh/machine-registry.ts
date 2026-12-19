import { translateUi } from "@/lib/i18n/ui";
import { apiErrorMessage } from "@/lib/api-errors";
import { desktopBridge } from "@/lib/desktop-bridge";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { fetchDeviceBundle, type DeviceBundleData } from "@/lib/mesh/device-bundle";
import { MachineLink } from "@/lib/mesh/machine-link";
import type { MachineClient } from "@/lib/mesh/machine-client";
import { dispatchMachineEvent } from "@/lib/mesh/machine-registry-actions";
import { emitMachineTransportChange } from "@/lib/mesh/machine-transport-events";
import { alternateBaseUrls, findReachableAddress } from "@/lib/mesh/machine-address-probe";
import {
  buildRegistryMachines,
  keepIfSame,
  usableBaseUrls,
} from "@/lib/mesh/machine-registry-bundle";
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
/** A machine out of reach has its other addresses tried at most this often… */
const ADDRESS_PROBE_MIN_INTERVAL_MS = 15_000;
/** …and less often while none answers (it is off, not moved), down to this. */
const ADDRESS_PROBE_MAX_INTERVAL_MS = 5 * 60_000;

/** One machine's address search: one at a time, spaced out while nothing answers. */
interface AddressProbe {
  running: boolean;
  notBefore: number;
  wait: number;
}

const links = new Map<string, MachineLink>();
const lastTokenRefreshAt = new Map<string, number>();
const addressProbes = new Map<string, AddressProbe>();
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

/**
 * The machines as the latest bundle read describes them: waits for a read in
 * flight (or starts one when none ran yet). Never rejects: the store's
 * `bundle` says whether it loaded.
 */
export async function settleDeviceBundle(): Promise<void> {
  // A read overtaken by a newer one hands over to it: wait for the last.
  while (loading) await loading;
  // A read that failed earlier is tried again: the send is what asks now.
  if (useMachineRegistryStore.getState().bundle !== "ready") await reloadDeviceBundle();
}

function requestTokenRefresh(nodeId: string): void {
  const now = Date.now();
  if (now - (lastTokenRefreshAt.get(nodeId) ?? 0) < TOKEN_REFRESH_MIN_INTERVAL_MS) return;
  lastTokenRefreshAt.set(nodeId, now);
  void reloadDeviceBundle(nodeId);
}

/**
 * Nothing answered at the address in use: try the machine's other approved
 * addresses (its advertised URLs, all pinned) and move its link to the first
 * that answers as that machine. Reads only: a failed action is never replayed
 * here. Once it moves, the bundle keeps that address while it lists it.
 */
function probeOtherAddresses(nodeId: string): void {
  const link = links.get(nodeId);
  const machine = useMachineRegistryStore.getState().machines[nodeId];
  const probe = addressProbes.get(nodeId) ?? {
    running: false,
    notBefore: 0,
    wait: ADDRESS_PROBE_MIN_INTERVAL_MS,
  };
  if (!link || !machine || probe.running || Date.now() < probe.notBefore) return;
  const candidates = alternateBaseUrls(machine.urls, link.baseUrl);
  if (candidates.length === 0) return;
  const started: AddressProbe = { ...probe, running: true };
  addressProbes.set(nodeId, started);
  void findReachableAddress(nodeId, candidates, link.token).then((baseUrl) => {
    // Unpaired, or answered at its address, meanwhile: this search is not the current one.
    if (addressProbes.get(nodeId) !== started) return;
    // Found: the next search may come as soon as ever. Nothing: spaced out further.
    const wait =
      baseUrl === null
        ? Math.min(probe.wait * 2, ADDRESS_PROBE_MAX_INTERVAL_MS)
        : ADDRESS_PROBE_MIN_INTERVAL_MS;
    const notBefore = Date.now() + (baseUrl === null ? probe.wait : ADDRESS_PROBE_MIN_INTERVAL_MS);
    addressProbes.set(nodeId, { running: false, notBefore, wait });
    // Replaced meanwhile (a new bundle, a new token): that link decides for itself.
    if (baseUrl !== null && links.get(nodeId) === link) moveLink(nodeId, baseUrl, link.token);
  });
}

/** Call the machine at `baseUrl` from now on, unless the bundle stopped listing it meanwhile. */
function moveLink(nodeId: string, baseUrl: string, token: string): void {
  const current = useMachineRegistryStore.getState().machines[nodeId];
  if (!current || !usableBaseUrls(current.urls).includes(baseUrl)) return;
  const moved = { ...current, baseUrl };
  useMachineRegistryStore.setState((state) => ({
    machines: { ...state.machines, [nodeId]: moved },
  }));
  syncLink(moved, token, isBrowserRemote());
}

async function applyBundle(bundle: DeviceBundleData, isLatest: () => boolean): Promise<void> {
  const browser = isBrowserRemote();
  // The desktop app pins each paired machine's certificate (main reads them
  // from the local service) before this client calls it.
  if (!browser) await desktopBridge.refreshMeshPeerPins();
  // Stopped meanwhile (nothing may open links any more), or a newer read applies instead.
  if (!started || !isLatest()) return;
  // Read the store after the await: a machine may have answered meanwhile.
  const previous = useMachineRegistryStore.getState();
  const { machines, peerIds, selfId } = buildRegistryMachines(bundle, previous.machines);
  const departed = previous.peerIds.filter((nodeId) => !peerIds.includes(nodeId));
  const snapshots = keptSnapshots(previous.snapshots, peerIds);
  // A reload that changed nothing publishes nothing new: no sidebar reader wakes.
  useMachineRegistryStore.setState({
    bundle: "ready",
    bundleProblem: null,
    deviceUuid: bundle.device_uuid,
    machines: keepIfSame(previous.machines, machines),
    peerIds: keepIfSame(previous.peerIds, peerIds),
    selfId,
    snapshots: keepIfSame(previous.snapshots, snapshots),
  });
  forgetDepartedMachines(new Set(peerIds), departed);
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

function forgetDepartedMachines(paired: ReadonlySet<string>, departed: readonly string[]): void {
  const gone = new Set(departed);
  for (const [nodeId, link] of links) {
    if (paired.has(nodeId)) continue;
    link.close();
    links.delete(nodeId);
    dropRemoteStatus(nodeId);
    gone.add(nodeId);
  }
  // Its conversations' sockets too: they use their own transport, not the link.
  for (const nodeId of gone) {
    addressProbes.delete(nodeId);
    emitMachineTransportChange(nodeId, "unpaired");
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
  const replaced =
    existing !== undefined && (!usable || existing.baseUrl !== baseUrl || existing.token !== token);
  if (replaced) {
    existing.close();
    links.delete(machine.nodeId);
  }
  if (!usable) {
    // Open conversations drop the old address and credential; they wait for a new client.
    if (replaced) emitMachineTransportChange(machine.nodeId, "rebound");
    return;
  }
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
    onUnreachable: probeOtherAddresses,
    onReachable: (nodeId) => addressProbes.delete(nodeId),
  });
  links.set(machine.nodeId, link);
  // Even a machine the mesh calls offline is tried: its socket backs off on its own.
  link.start();
  // Open conversations of it (on an old address, or left without one when its
  // link dropped) reconnect through this one.
  emitMachineTransportChange(machine.nodeId, "rebound");
}
