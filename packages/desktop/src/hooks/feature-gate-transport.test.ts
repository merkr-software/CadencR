// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteConversation } from "@/lib/mesh/sidebar-merge";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  requireMachineClient: vi.fn(),
  getPendingGate: vi.fn(),
  respondGate: vi.fn(),
}));
vi.mock("@/hooks/useRemoteSidebar", () => ({ lookupRemoteConversation: mocks.lookup }));
vi.mock("@/lib/mesh/machine-registry", () => ({
  requireMachineClient: mocks.requireMachineClient,
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getPendingGate: mocks.getPendingGate,
  respondGate: mocks.respondGate,
}));

const { featureGateTransport, useRowFeatureStatus } = await import("./feature-gate-transport");
const { selectRemotePendingRequestId, useRemoteStatusStore } =
  await import("@/stores/remote-status-store");

const CONVERSATION = {
  rowId: -4,
  nodeId: "node-b",
  featureId: 12,
  offline: false,
} as RemoteConversation;

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("featureGateTransport", () => {
  it("reads and answers this machine's rows on the local service", async () => {
    mocks.getPendingGate.mockResolvedValue({ request_id: "r1" });
    const transport = featureGateTransport(8);
    expect(transport.keyPrefix).toEqual(["/api/features", 8, "pending-gate"]);
    await transport.fetch(new AbortController().signal);
    await transport.respond({ request_id: "r1", decision: { kind: "allow_once" } } as never);
    expect(mocks.getPendingGate).toHaveBeenCalledWith(8, expect.any(AbortSignal));
    expect(mocks.respondGate).toHaveBeenCalledWith(
      8,
      expect.objectContaining({ request_id: "r1" }),
    );
    expect(mocks.requireMachineClient).not.toHaveBeenCalled();
  });

  it("reads and answers another machine's row on that machine, with its own id", async () => {
    mocks.lookup.mockReturnValue(CONVERSATION);
    const client = {
      get: vi.fn(async () => ({ request_id: "r2" })),
      post: vi.fn(async () => ({})),
    };
    mocks.requireMachineClient.mockReturnValue(client);
    const transport = featureGateTransport(-4);
    expect(transport.keyPrefix).toEqual(["mesh", "node-b", "pending-gate", 12]);
    expect(transport.available).toBe(true);
    await transport.fetch(new AbortController().signal);
    await transport.respond({ request_id: "r2", decision: { kind: "deny" } } as never);
    expect(client.get).toHaveBeenCalledWith("/api/features/12/pending-gate", expect.anything());
    expect(client.post).toHaveBeenCalledWith(
      "/api/features/12/respond-gate",
      expect.objectContaining({ request_id: "r2" }),
    );
    expect(mocks.getPendingGate).not.toHaveBeenCalled();
    expect(mocks.respondGate).not.toHaveBeenCalled();
  });

  it("treats a 404 as no open gate", async () => {
    mocks.lookup.mockReturnValue(CONVERSATION);
    const notFound = Object.assign(new Error("404"), {
      isAxiosError: true,
      response: { status: 404 },
    });
    mocks.requireMachineClient.mockReturnValue({
      get: vi.fn(async () => Promise.reject(notFound)),
    });
    await expect(featureGateTransport(-4).fetch(new AbortController().signal)).resolves.toBeNull();
  });

  it("does not ask an offline machine", () => {
    mocks.lookup.mockReturnValue({ ...CONVERSATION, offline: true });
    expect(featureGateTransport(-4).available).toBe(false);
  });
});

describe("selectRemotePendingRequestId", () => {
  it("is the newest waiting request of the conversation on its machine", () => {
    const entry = (featureId: number, seq: number, requestId: string, status = "question") => ({
      status,
      kind: "permission",
      requestId,
      featureId,
      seq,
    });
    const state = {
      byMachine: {
        "node-b": {
          epoch: 1,
          snapshotSeq: 0,
          byFeature: {},
          bySession: { 1: entry(12, 3, "old"), 2: entry(12, 9, "new"), 3: entry(13, 20, "other") },
        },
      },
    } as never;
    expect(selectRemotePendingRequestId(state, "node-b", 12)).toBe("new");
    expect(selectRemotePendingRequestId(state, "node-c", 12)).toBeNull();
  });
});

describe("useRowFeatureStatus", () => {
  it("reads a remote row's status and pending kind from its machine's book", () => {
    mocks.lookup.mockReturnValue(CONVERSATION);
    useRemoteStatusStore.setState({
      byMachine: {
        "node-b": {
          epoch: 1,
          snapshotSeq: 0,
          byFeature: {},
          bySession: {
            1: { status: "agent", kind: null, featureId: 12, seq: 1 },
            2: { status: "question", kind: "permission", requestId: "r", featureId: 12, seq: 2 },
          },
        },
      },
    } as never);
    const { result } = renderHook(() => useRowFeatureStatus(-4));
    expect(result.current).toEqual({ status: "question", kind: "permission" });
  });

  it("is idle for a remote row whose conversation is unknown", () => {
    mocks.lookup.mockReturnValue(undefined);
    const { result } = renderHook(() => useRowFeatureStatus(-9));
    expect(result.current).toEqual({ status: "idle", kind: null });
  });
});
