import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getFeatureAgentState: vi.fn(),
  getMachineClient: vi.fn(),
  getMachineFeatureAgentState: vi.fn(),
}));

vi.mock("@/api/generated", () => ({ getFeatureAgentState: mocks.getFeatureAgentState }));
vi.mock("@/lib/mesh/machine-registry", () => ({
  getMachineClient: mocks.getMachineClient,
  requireMachineClient: (nodeId: string) => {
    const client: unknown = mocks.getMachineClient(nodeId);
    if (!client) throw new Error("This conversation's machine is not reachable.");
    return client;
  },
}));
vi.mock("@/lib/mesh/machine-api", () => ({
  getMachineFeatureAgentState: mocks.getMachineFeatureAgentState,
}));
vi.mock("@/lib/ws-url", () => ({
  getWsUrl: () => "ws://127.0.0.1:5004/ws",
  getWsProtocols: () => ["local"],
}));

const {
  fetchSessionAgentState,
  isRemoteSessionId,
  remoteSessionId,
  remoteSessionNode,
  sessionAgentStateQuery,
  sessionSocketTarget,
} = await import("./ws-session-targets");

const machineClient = {
  nodeId: "node-a-1",
  socket: () => ({ url: "wss://10.0.0.5:5004/ws", protocols: ["cadencr-token.t"] }),
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("remote session ids", () => {
  it("round-trips a machine id, dashes included", () => {
    const id = remoteSessionId("node-a-1", 42);
    expect(id).toBe("ws-remote-node-a-1-42");
    expect(remoteSessionNode(id)).toBe("node-a-1");
    expect(isRemoteSessionId(id)).toBe(true);
  });

  it("leaves this machine's sessions alone", () => {
    expect(remoteSessionNode("ws-feature-42")).toBeNull();
    expect(isRemoteSessionId("ws-feature-42")).toBe(false);
  });
});

describe("sessionSocketTarget", () => {
  it("keeps this machine's socket on the connection banner", () => {
    expect(sessionSocketTarget("ws-feature-1")).toEqual({
      url: "ws://127.0.0.1:5004/ws",
      protocols: ["local"],
      statusChannel: "session",
    });
  });

  it("opens another machine's socket with its token, off the banner", () => {
    mocks.getMachineClient.mockReturnValue(machineClient);
    const target = sessionSocketTarget(remoteSessionId("node-a-1", 1));
    expect(mocks.getMachineClient).toHaveBeenCalledWith("node-a-1");
    expect(target).toEqual({ url: "wss://10.0.0.5:5004/ws", protocols: ["cadencr-token.t"] });
  });

  it("opens nothing while the machine has no client", () => {
    mocks.getMachineClient.mockReturnValue(null);
    expect(sessionSocketTarget(remoteSessionId("node-a-1", 1))).toBeNull();
  });
});

describe("fetchSessionAgentState", () => {
  const params = { session: 7 };

  it("reads this machine's sessions from the local service", async () => {
    mocks.getFeatureAgentState.mockResolvedValue({ sessions: [] });
    await fetchSessionAgentState("ws-feature-3", 3, params);
    expect(mocks.getFeatureAgentState).toHaveBeenCalledWith(3, params);
    expect(mocks.getMachineFeatureAgentState).not.toHaveBeenCalled();
  });

  it("reads another machine's sessions from that machine, with its ids", async () => {
    mocks.getMachineClient.mockReturnValue(machineClient);
    mocks.getMachineFeatureAgentState.mockResolvedValue({ sessions: [] });
    await fetchSessionAgentState(remoteSessionId("node-a-1", 3), 3, params);
    expect(mocks.getMachineFeatureAgentState).toHaveBeenCalledWith(
      machineClient,
      3,
      params,
      undefined,
    );
    expect(mocks.getFeatureAgentState).not.toHaveBeenCalled();
  });

  it("fails visibly when the machine cannot be reached", async () => {
    mocks.getMachineClient.mockReturnValue(null);
    await expect(fetchSessionAgentState(remoteSessionId("node-a-1", 3), 3, params)).rejects.toThrow(
      "not reachable",
    );
  });
});

describe("sessionAgentStateQuery", () => {
  it("keeps the generated key and fetch for this machine", () => {
    expect(sessionAgentStateQuery("ws-feature-3", 3, { limit: 50 })).toEqual({});
  });

  it("scopes another machine's history query to that machine", async () => {
    mocks.getMachineClient.mockReturnValue(machineClient);
    mocks.getMachineFeatureAgentState.mockResolvedValue({ sessions: [] });
    const query = sessionAgentStateQuery(remoteSessionId("node-a-1", 3), 3, { limit: 50 });
    expect(query.queryKey).toEqual(["mesh", "node-a-1", "agent-state", 3, { limit: 50 }]);
    const signal = new AbortController().signal;
    await query.queryFn?.({ signal } as never);
    expect(mocks.getMachineFeatureAgentState).toHaveBeenCalledWith(
      machineClient,
      3,
      { limit: 50 },
      signal,
    );
  });
});
