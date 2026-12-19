// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceBundleData } from "./device-bundle";
import type { MachineLinkOptions } from "./machine-link";

const mocks = vi.hoisted(() => ({
  fetchDeviceBundle: vi.fn(),
  refreshMeshPeerPins: vi.fn(),
  findReachableAddress: vi.fn(),
  links: [] as {
    options: MachineLinkOptions;
    start: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    scheduleSnapshot: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock("./device-bundle", () => ({ fetchDeviceBundle: mocks.fetchDeviceBundle }));
vi.mock("./machine-address-probe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./machine-address-probe")>()),
  findReachableAddress: mocks.findReachableAddress,
}));
vi.mock("@/lib/desktop-bridge", () => ({
  desktopBridge: { refreshMeshPeerPins: mocks.refreshMeshPeerPins },
}));
vi.mock("./machine-link", () => ({
  MachineLink: class {
    readonly client: { nodeId: string };
    readonly baseUrl: string;
    readonly token: string;
    readonly start = vi.fn();
    readonly close = vi.fn();
    readonly reconnect = vi.fn();
    readonly scheduleSnapshot = vi.fn();
    readonly isSocketLive = vi.fn(() => true);
    constructor(options: MachineLinkOptions) {
      this.client = { nodeId: options.nodeId };
      this.baseUrl = options.baseUrl;
      this.token = options.token;
      mocks.links.push({
        options,
        start: this.start,
        close: this.close,
        scheduleSnapshot: this.scheduleSnapshot,
      });
    }
  },
}));

const { getMachineClient, reloadDeviceBundle, settleDeviceBundle, startMachineRegistry } =
  await import("./machine-registry");
const { useMachineRegistryStore, INITIAL_MACHINE_REGISTRY } =
  await import("@/stores/machine-registry-store");
const { onMachineTransportChange } = await import("./machine-transport-events");

const transportChanges: string[] = [];
onMachineTransportChange((nodeId, change) => transportChanges.push(`${nodeId}:${change}`));

const FINGERPRINT = Array.from({ length: 32 }, () => "AB").join(":");

function bundle(
  token = "token-1",
  withBox = true,
  urls = ["https://10.0.0.5:5004"],
): DeviceBundleData {
  return {
    device_uuid: "device",
    machines: [
      { node_id: "self", name: "laptop", is_self: true, online: true, urls: [] },
      ...(withBox
        ? [
            {
              node_id: "box",
              name: "devbox-01",
              is_self: false,
              online: true,
              urls,
              fingerprint: FINGERPRINT,
              device_token: token,
            },
          ]
        : []),
    ],
  };
}

let stop: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.links.length = 0;
  transportChanges.length = 0;
  mocks.fetchDeviceBundle.mockReset().mockResolvedValue(bundle());
  mocks.refreshMeshPeerPins.mockReset().mockResolvedValue(undefined);
  useMachineRegistryStore.setState(INITIAL_MACHINE_REGISTRY);
});

afterEach(() => {
  stop();
  vi.useRealTimers();
});

async function started(): Promise<void> {
  stop = startMachineRegistry();
  await vi.waitFor(() =>
    expect(useMachineRegistryStore.getState()).toMatchObject({
      bundle: "ready",
      bundleProblem: null,
    }),
  );
  // Each new link tells the machine's conversations; the cases below count from here.
  transportChanges.length = 0;
}

describe("machine registry", () => {
  it("has main pin the machines' certificates before opening a link to one", async () => {
    mocks.refreshMeshPeerPins.mockImplementation(() => {
      // The renderer hands over no origin or certificate: main reads them itself.
      expect(mocks.links).toHaveLength(0);
      return Promise.resolve();
    });
    await started();
    expect(mocks.refreshMeshPeerPins).toHaveBeenCalledWith();
    expect(mocks.links).toHaveLength(1);
    expect(mocks.links[0].start).toHaveBeenCalledTimes(1);
    expect(getMachineClient("box")).toEqual({ nodeId: "box" });
    // This machine keeps the local client.
    expect(getMachineClient("self")).toBeNull();
  });

  it("asks the bundle for a new token when a machine refuses it, at most every 30 s", async () => {
    await started();
    const { onAuthRejected } = mocks.links[0].options;
    mocks.fetchDeviceBundle.mockResolvedValue(bundle("token-2"));

    onAuthRejected("box");
    await vi.waitFor(() => expect(mocks.fetchDeviceBundle).toHaveBeenLastCalledWith("box"));
    await vi.waitFor(() => expect(mocks.links).toHaveLength(2));
    // The new token replaces the link.
    expect(mocks.links[0].close).toHaveBeenCalled();
    expect(mocks.links[1].options.token).toBe("token-2");
    // Its open conversations reconnect with the new token too.
    expect(transportChanges).toEqual(["box:rebound"]);

    const calls = mocks.fetchDeviceBundle.mock.calls.length;
    mocks.links[1].options.onAuthRejected("box");
    expect(mocks.fetchDeviceBundle).toHaveBeenCalledTimes(calls);

    vi.advanceTimersByTime(30_000);
    mocks.links[1].options.onAuthRejected("box");
    await vi.waitFor(() => expect(mocks.fetchDeviceBundle).toHaveBeenCalledTimes(calls + 1));
  });

  it("reads the bundle again when a newer read overtook a token refresh", async () => {
    await started();
    let finishRefresh: (value: DeviceBundleData) => void = () => undefined;
    mocks.fetchDeviceBundle.mockImplementationOnce(
      () => new Promise<DeviceBundleData>((resolve) => (finishRefresh = resolve)),
    );
    const refresh = reloadDeviceBundle("box");
    // A refresh for another machine starts while the first is in flight, and applies.
    await reloadDeviceBundle("other");
    const calls = mocks.fetchDeviceBundle.mock.calls.length;
    finishRefresh(bundle("token-2"));
    await refresh;
    // The overtaken read may have provisioned a token the newer one missed.
    await vi.waitFor(() => expect(mocks.fetchDeviceBundle).toHaveBeenCalledTimes(calls + 1));
    expect(mocks.fetchDeviceBundle).toHaveBeenLastCalledWith(undefined);
  });

  it("publishes nothing new when a reload changed nothing, so no sidebar reader wakes", async () => {
    await started();
    const before = useMachineRegistryStore.getState();
    await reloadDeviceBundle();
    const after = useMachineRegistryStore.getState();
    expect(after.machines).toBe(before.machines);
    expect(after.peerIds).toBe(before.peerIds);
    expect(after.snapshots).toBe(before.snapshots);
  });

  it("asks a kept link for its lists again while its machine is not online", async () => {
    await started();
    mocks.links[0].scheduleSnapshot.mockClear();
    await reloadDeviceBundle();
    expect(mocks.links).toHaveLength(1);
    expect(mocks.links[0].scheduleSnapshot).toHaveBeenCalledWith(0);
  });

  it("closes the link of a machine the bundle no longer lists", async () => {
    await started();
    mocks.fetchDeviceBundle.mockResolvedValue(bundle("token-1", false));
    await reloadDeviceBundle();
    expect(mocks.links[0].close).toHaveBeenCalled();
    expect(getMachineClient("box")).toBeNull();
    expect(useMachineRegistryStore.getState().peerIds).toEqual([]);
    // Its open conversations close too: they do not use the link's socket.
    expect(transportChanges).toEqual(["box:unpaired"]);
  });

  it("moves a machine out of reach to its other address that answers, and keeps it", async () => {
    const urls = ["https://stale.tail.ts.net", "https://10.0.0.5:5004"];
    mocks.fetchDeviceBundle.mockResolvedValue(bundle("token-1", true, urls));
    mocks.findReachableAddress.mockResolvedValue("https://10.0.0.5:5004");
    await started();
    expect(mocks.links[0].options.baseUrl).toBe("https://stale.tail.ts.net");

    mocks.links[0].options.onUnreachable?.("box");
    await vi.waitFor(() => expect(mocks.links).toHaveLength(2));
    expect(mocks.findReachableAddress).toHaveBeenCalledWith(
      "box",
      ["https://10.0.0.5:5004"],
      "token-1",
    );
    expect(mocks.links[0].close).toHaveBeenCalled();
    expect(mocks.links[1].options.baseUrl).toBe("https://10.0.0.5:5004");
    expect(useMachineRegistryStore.getState().machines.box.baseUrl).toBe("https://10.0.0.5:5004");
    expect(transportChanges).toEqual(["box:rebound"]);

    // A later bundle keeps the address that answered.
    await reloadDeviceBundle();
    expect(mocks.links).toHaveLength(2);
    // And a burst of failures probes at most every 15 s.
    mocks.links[1].options.onUnreachable?.("box");
    expect(mocks.findReachableAddress).toHaveBeenCalledTimes(1);
  });

  it("reconnects a machine's conversations when its link comes back after it dropped", async () => {
    await started();
    // No token for it any more: the link drops, its conversations wait.
    mocks.fetchDeviceBundle.mockResolvedValue({
      ...bundle(),
      machines: bundle().machines.map((machine) =>
        machine.is_self ? machine : { ...machine, device_token: null },
      ),
    });
    await reloadDeviceBundle();
    expect(getMachineClient("box")).toBeNull();
    expect(transportChanges).toEqual(["box:rebound"]);

    mocks.fetchDeviceBundle.mockResolvedValue(bundle("token-2"));
    await reloadDeviceBundle();
    expect(getMachineClient("box")).not.toBeNull();
    // Told again once there is a client to reconnect through.
    expect(transportChanges).toEqual(["box:rebound", "box:rebound"]);
  });

  it("probes one at a time, less often while nothing answers, and never an address dropped meanwhile", async () => {
    const urls = ["https://stale.tail.ts.net", "https://10.0.0.5:5004"];
    mocks.fetchDeviceBundle.mockResolvedValue(bundle("token-1", true, urls));
    let answer: (url: string | null) => void = () => undefined;
    mocks.findReachableAddress.mockImplementation(
      () => new Promise<string | null>((resolve) => (answer = resolve)),
    );
    await started();
    const { onUnreachable } = mocks.links[0].options;
    onUnreachable?.("box");
    vi.advanceTimersByTime(20_000);
    onUnreachable?.("box");
    // Still searching: no second search over it.
    expect(mocks.findReachableAddress).toHaveBeenCalledTimes(1);

    answer(null);
    await vi.waitFor(() => expect(mocks.findReachableAddress).toHaveBeenCalledTimes(1));
    vi.advanceTimersByTime(16_000);
    onUnreachable?.("box");
    expect(mocks.findReachableAddress).toHaveBeenCalledTimes(2);
    // Nothing answered twice: the next search waits 30 s, then 60 s.
    answer(null);
    await Promise.resolve();
    vi.advanceTimersByTime(16_000);
    onUnreachable?.("box");
    expect(mocks.findReachableAddress).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(16_000);
    onUnreachable?.("box");
    expect(mocks.findReachableAddress).toHaveBeenCalledTimes(3);
    answer(null);
    await Promise.resolve();
    // It answered at its address meanwhile: the next search does not wait the backoff.
    mocks.links[0].options.onReachable?.("box");
    onUnreachable?.("box");
    expect(mocks.findReachableAddress).toHaveBeenCalledTimes(4);

    // The bundle stops listing the address found before the search ends: kept off it.
    mocks.fetchDeviceBundle.mockResolvedValue(
      bundle("token-1", true, ["https://stale.tail.ts.net"]),
    );
    await reloadDeviceBundle();
    answer("https://10.0.0.5:5004");
    await Promise.resolve();
    expect(mocks.links).toHaveLength(1);
    expect(useMachineRegistryStore.getState().machines.box.baseUrl).toBe(
      "https://stale.tail.ts.net",
    );
  });

  it("shows a bundle that failed to load, with its reason", async () => {
    mocks.fetchDeviceBundle.mockRejectedValue(new Error("service down"));
    stop = startMachineRegistry();
    await vi.waitFor(() => expect(useMachineRegistryStore.getState().bundle).toBe("failed"));
    expect(useMachineRegistryStore.getState().bundleProblem).toBe("service down");

    // A send that needs the machines reads them again rather than refusing on the old failure.
    mocks.fetchDeviceBundle.mockResolvedValue(bundle());
    await settleDeviceBundle();
    expect(useMachineRegistryStore.getState().bundle).toBe("ready");
  });
});
