// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceBundleData } from "./device-bundle";
import type { MachineLinkOptions } from "./machine-link";

const mocks = vi.hoisted(() => ({
  fetchDeviceBundle: vi.fn(),
  setMeshPeerPins: vi.fn(),
  links: [] as {
    options: MachineLinkOptions;
    start: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    scheduleSnapshot: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock("./device-bundle", () => ({ fetchDeviceBundle: mocks.fetchDeviceBundle }));
vi.mock("@/lib/desktop-bridge", () => ({
  desktopBridge: { setMeshPeerPins: mocks.setMeshPeerPins },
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

const { getMachineClient, reloadDeviceBundle, startMachineRegistry } =
  await import("./machine-registry");
const { useMachineRegistryStore, INITIAL_MACHINE_REGISTRY } =
  await import("@/stores/machine-registry-store");

const FINGERPRINT = Array.from({ length: 32 }, () => "AB").join(":");

function bundle(token = "token-1", withBox = true): DeviceBundleData {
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
              urls: ["https://10.0.0.5:5004"],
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
  mocks.fetchDeviceBundle.mockReset().mockResolvedValue(bundle());
  mocks.setMeshPeerPins.mockReset().mockResolvedValue(undefined);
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
}

describe("machine registry", () => {
  it("pins each machine's certificate before opening a link to it", async () => {
    await started();
    expect(mocks.setMeshPeerPins).toHaveBeenCalledWith([
      { url: "https://10.0.0.5:5004", fingerprint: FINGERPRINT },
    ]);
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
  });

  it("shows a bundle that failed to load, with its reason", async () => {
    mocks.fetchDeviceBundle.mockRejectedValue(new Error("service down"));
    stop = startMachineRegistry();
    await vi.waitFor(() => expect(useMachineRegistryStore.getState().bundle).toBe("failed"));
    expect(useMachineRegistryStore.getState().bundleProblem).toBe("service down");
  });
});
