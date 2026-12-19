// @vitest-environment happy-dom
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEnvelope } from "@/lib/ws-envelope";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";

interface LifecycleOptions {
  resync: () => void;
  onMessage: (data: string) => void;
  replay: (connection: { sendJson: (value: unknown) => void }) => void;
}

const mocks = vi.hoisted(() => ({
  lists: vi.fn(),
  lifecycle: [] as LifecycleOptions[],
  invalidateFollows: vi.fn(),
}));
vi.mock("@/lib/ws-lifecycle", () => ({
  openLifecycleSocket: (options: LifecycleOptions) => {
    mocks.lifecycle.push(options);
    return { close: vi.fn(), isOpen: () => true, isConnecting: () => false };
  },
  registerSocketRetry: vi.fn(),
  retireSocket: vi.fn(),
}));
vi.mock("@/lib/mesh/machine-client", () => ({
  createMachineClient: () => ({ socket: () => ({ url: "wss://b/ws", protocols: [] }) }),
}));
vi.mock("@/lib/mesh/machine-api", () => ({
  listMachineProjects: () => mocks.lists(),
  listMachineActiveFeatures: async () => [],
}));
vi.mock("@/lib/mesh/snapshot-cache", () => ({ writeCachedSnapshot: vi.fn() }));
vi.mock("@/lib/mesh/remote-follow", () => ({
  invalidateMachineRemoteFollows: mocks.invalidateFollows,
}));

const { MachineLink } = await import("./machine-link");

const LOST = () => new AxiosError("Network Error", "ERR_NETWORK");
function refused(status: number): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError("refused", String(status), undefined, undefined, {
    status,
    statusText: "",
    headers,
    config: { headers },
    data: {},
  });
}

function link() {
  const made = new MachineLink({
    nodeId: "node-b",
    baseUrl: "https://b",
    token: "t",
    browser: false,
    onAuthRejected: vi.fn(),
  });
  made.start();
  return made;
}

/** Let the read due now (and its answer) run. */
async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.lists.mockReset();
  mocks.invalidateFollows.mockReset();
  mocks.lifecycle.length = 0;
  useMachineRegistryStore.setState({
    ...INITIAL_MACHINE_REGISTRY,
    machines: { "node-b": { nodeId: "node-b", name: "devbox" } as never },
  });
});
afterEach(() => vi.useRealTimers());

describe("MachineLink lists", () => {
  it("tries a first read that found no answer again, backing off, until it passes", async () => {
    mocks.lists.mockRejectedValueOnce(LOST()).mockRejectedValueOnce(LOST()).mockResolvedValue([]);
    const made = link();
    await tick(0);
    expect(mocks.lists).toHaveBeenCalledTimes(1);
    await tick(2_000);
    expect(mocks.lists).toHaveBeenCalledTimes(2);
    await tick(3_999);
    expect(mocks.lists).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(mocks.lists).toHaveBeenCalledTimes(3);
    expect(useMachineRegistryStore.getState().snapshots["node-b"]).toBeDefined();
    // Passed: nothing more is read until something says the lists moved.
    await tick(60_000);
    expect(mocks.lists).toHaveBeenCalledTimes(3);
    made.close();
  });

  it("does not retry a refusal, and stops retrying after its limit", async () => {
    mocks.lists.mockRejectedValue(refused(403));
    const refusedLink = link();
    await tick(120_000);
    expect(mocks.lists).toHaveBeenCalledTimes(1);
    refusedLink.close();

    mocks.lists.mockReset();
    mocks.lists.mockRejectedValue(refused(503));
    const busy = link();
    await tick(600_000);
    expect(mocks.lists).toHaveBeenCalledTimes(7);
    busy.close();
  });

  it("cancels a pending retry when the link closes", async () => {
    mocks.lists.mockRejectedValue(LOST());
    const made = link();
    await tick(0);
    made.close();
    await tick(60_000);
    expect(mocks.lists).toHaveBeenCalledTimes(1);
  });

  it("reads the lists again on the socket's first open when the first read failed", async () => {
    mocks.lists.mockRejectedValueOnce(refused(403)).mockResolvedValue([]);
    const made = link();
    await tick(0);
    mocks.lifecycle[0].resync();
    await tick(2_000);
    expect(mocks.lists).toHaveBeenCalledTimes(2);
    made.close();
  });

  it("reads now on a reconnect or refresh instead of waiting out a retry's backoff", async () => {
    mocks.lists
      .mockRejectedValueOnce(LOST())
      .mockRejectedValueOnce(LOST())
      .mockRejectedValueOnce(LOST())
      .mockResolvedValue([]);
    const made = link();
    await tick(0); // fails: retry in 2 s
    await tick(2_000); // fails: retry in 4 s
    await tick(4_000); // fails: retry in 8 s
    expect(mocks.lists).toHaveBeenCalledTimes(3);
    // The machine is back: its socket reopens long before that 8 s retry.
    mocks.lifecycle[0].resync();
    await tick(2_000);
    expect(mocks.lists).toHaveBeenCalledTimes(4);
    expect(useMachineRegistryStore.getState().snapshots["node-b"]).toBeDefined();
    // The earlier request replaced the retry: no read is left pending.
    await tick(60_000);
    expect(mocks.lists).toHaveBeenCalledTimes(4);
    made.close();
  });
});

describe("MachineLink follows", () => {
  it("subscribes to the machine's follow changes and refetches that conversation's follows", async () => {
    mocks.lists.mockResolvedValue([]);
    const made = link();
    const sent: unknown[] = [];
    mocks.lifecycle[0].replay({ sendJson: (value) => sent.push(value) });
    expect(sent).toContainEqual(expect.objectContaining({ action: "subscribe.mesh_events" }));
    mocks.lifecycle[0].onMessage(
      JSON.stringify(createEnvelope("app", "mesh_follow_changed", { feature_id: 7 })),
    );
    expect(mocks.invalidateFollows).toHaveBeenCalledWith("node-b", 7);
    made.close();
  });
});
