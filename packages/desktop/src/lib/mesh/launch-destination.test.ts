import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacementAnswer } from "@/api/generated";
import { setLaunchTarget, useLaunchMachineStore } from "@/stores/launch-machine-store";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";

const mocks = vi.hoisted(() => ({
  placeTask: vi.fn(),
  toastError: vi.fn(),
  projectSettings: vi.fn(),
  settleDeviceBundle: vi.fn(),
}));
vi.mock("./machine-registry", () => ({ settleDeviceBundle: mocks.settleDeviceBundle }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  placeTask: mocks.placeTask,
  getGetProjectSettingsQueryOptions: (projectId: number) => ({
    queryKey: ["project-settings", projectId],
    queryFn: mocks.projectSettings,
  }),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError } }));

const {
  launchDestination,
  LaunchTargetGoneError,
  PlacementBlockedError,
  resolveAutoForSend,
  resolveAutoPlacement,
  resolveLaunchDestination,
} = await import("./launch-destination");

const entry = (node_id: string, name: string, is_self = false) => ({
  node_id,
  name,
  is_self,
  eligible: true,
  reasons: ["has_project" as const],
  exclusions: [],
  detail: null,
});

function answer(chosen: string | null): PlacementAnswer {
  const ranked = [entry("node-a", "laptop", true), entry("node-b", "devbox")];
  const first = ranked.find((candidate) => candidate.node_id === chosen);
  return {
    chosen: first ? { node_id: first.node_id, name: first.name } : null,
    pinned_node_id: null,
    ranked: first
      ? [first, ...ranked.filter((candidate) => candidate !== first)]
      : ranked.map((candidate) => ({
          ...candidate,
          eligible: false,
          exclusions: ["offline" as const],
        })),
  };
}

beforeEach(() => {
  mocks.placeTask.mockReset();
  mocks.toastError.mockReset();
  mocks.projectSettings.mockReset();
  mocks.settleDeviceBundle.mockReset().mockResolvedValue(undefined);
  useLaunchMachineStore.setState({ targets: {}, starts: {} });
  useMachineRegistryStore.setState({
    ...INITIAL_MACHINE_REGISTRY,
    bundle: "ready",
    selfId: "node-a",
    peerIds: ["node-b", "node-c"],
    machines: {
      "node-b": { nodeId: "node-b", name: "devbox", connection: "online", baseUrl: "https://b" },
      "node-c": {
        nodeId: "node-c",
        name: "nas",
        connection: "cert_untrusted",
        baseUrl: "https://c",
      },
    } as never,
  });
});

describe("launchDestination", () => {
  it("is this machine by default and Auto by default for a pinned project", () => {
    expect(launchDestination(5, false)).toEqual({ kind: "here" });
    expect(launchDestination(5, true)).toEqual({ kind: "auto" });
  });

  it("follows the pick, this machine meaning here", () => {
    setLaunchTarget(5, { kind: "machine", nodeId: "node-b" });
    expect(launchDestination(5, true)).toEqual({ kind: "machine", nodeId: "node-b" });
    setLaunchTarget(5, { kind: "machine", nodeId: "node-a" });
    expect(launchDestination(5, true)).toEqual({ kind: "here" });
    setLaunchTarget(5, { kind: "auto" });
    expect(launchDestination(5, false)).toEqual({ kind: "auto" });
    useMachineRegistryStore.setState({ peerIds: [] });
    expect(launchDestination(5, true)).toEqual({ kind: "here" });
  });

  it("never runs here in place of a picked machine unpaired since", () => {
    setLaunchTarget(5, { kind: "machine", nodeId: "node-b" });
    useMachineRegistryStore.setState({ peerIds: ["node-c"] });
    expect(() => launchDestination(5, false)).toThrow(LaunchTargetGoneError);
    // Even when it was the last other machine.
    useMachineRegistryStore.setState({ peerIds: [] });
    expect(() => launchDestination(5, false)).toThrow(LaunchTargetGoneError);
  });

  it("queues for a picked machine that is offline at send time", () => {
    const { machines } = useMachineRegistryStore.getState();
    useMachineRegistryStore.setState({
      machines: {
        ...machines,
        "node-b": { ...machines["node-b"], connection: "offline" },
      } as never,
    });
    setLaunchTarget(5, { kind: "machine", nodeId: "node-b" });
    expect(launchDestination(5, false)).toEqual({ kind: "queue", nodeId: "node-b" });
  });
});

describe("resolveLaunchDestination", () => {
  it("reads the pin only when nothing is picked, from the cache when it has it", async () => {
    const queryClient = new QueryClient();
    setLaunchTarget(5, { kind: "machine", nodeId: "node-b" });
    await expect(resolveLaunchDestination(queryClient, 5, 3)).resolves.toEqual({
      kind: "machine",
      nodeId: "node-b",
    });
    expect(mocks.projectSettings).not.toHaveBeenCalled();

    useLaunchMachineStore.setState({ targets: {} });
    queryClient.setQueryData(["project-settings", 3], [{ key: "preferred_machine", value: "b" }]);
    await expect(resolveLaunchDestination(queryClient, 5, 3)).resolves.toEqual({ kind: "auto" });
    expect(mocks.projectSettings).not.toHaveBeenCalled();
  });

  it("refuses, saying why, when the picked machine was unpaired", async () => {
    setLaunchTarget(5, { kind: "machine", nodeId: "node-b" });
    useMachineRegistryStore.setState({ peerIds: [] });
    await expect(resolveLaunchDestination(new QueryClient(), 5, 3)).rejects.toBeInstanceOf(
      LaunchTargetGoneError,
    );
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/no longer paired/), {
      scope: { featureId: 5, projectId: 3 },
    });
  });

  it("waits for the bundle before deciding a pick or a preferred machine", async () => {
    useMachineRegistryStore.setState({ bundle: "loading", peerIds: [] });
    mocks.settleDeviceBundle.mockImplementation(() => {
      useMachineRegistryStore.setState({ bundle: "ready", peerIds: ["node-b"] });
      return Promise.resolve();
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(["project-settings", 3], [{ key: "preferred_machine", value: "b" }]);
    await expect(resolveLaunchDestination(queryClient, 5, 3)).resolves.toEqual({ kind: "auto" });
    expect(mocks.settleDeviceBundle).toHaveBeenCalled();
  });

  it("does not wait for the bundle when nothing points elsewhere", async () => {
    useMachineRegistryStore.setState({ bundle: "loading", peerIds: [] });
    const queryClient = new QueryClient();
    queryClient.setQueryData(["project-settings", 3], []);
    await expect(resolveLaunchDestination(queryClient, 5, 3)).resolves.toEqual({ kind: "here" });
    expect(mocks.settleDeviceBundle).not.toHaveBeenCalled();
  });

  it("refuses a pick while the machines cannot be loaded", async () => {
    setLaunchTarget(5, { kind: "machine", nodeId: "node-b" });
    useMachineRegistryStore.setState({ bundle: "failed", bundleProblem: "service down" });
    await expect(resolveLaunchDestination(new QueryClient(), 5, 3)).rejects.toThrow(
      /could not be loaded.*service down/,
    );
    expect(mocks.toastError).toHaveBeenCalled();
  });

  it("says so and keeps the draft when the pin cannot be read", async () => {
    mocks.projectSettings.mockRejectedValue(new Error("service down"));
    await expect(resolveLaunchDestination(new QueryClient(), 5, 3)).rejects.toThrow("service down");
    expect(mocks.toastError).toHaveBeenCalledWith("service down", { scope: { projectId: 3 } });
  });
});

describe("resolveAutoPlacement", () => {
  it("asks again with the provider about to run and the machines this client cannot reach", async () => {
    mocks.placeTask.mockResolvedValue(answer("node-b"));
    const placed = await resolveAutoPlacement(new QueryClient(), {
      projectId: 3,
      providerId: "claude_code",
      modelId: "haiku",
    });
    expect(placed.nodeId).toBe("node-b");
    expect(placed.summary).toMatchObject({ node_id: "node-b", reasons: ["has_project"] });
    expect(mocks.placeTask).toHaveBeenCalledWith(
      {
        project_id: 3,
        provider_id: "claude_code",
        model_id: "haiku",
        exclude_unreachable: ["node-c"],
      },
      expect.anything(),
    );
  });

  it("reads this machine as null", async () => {
    mocks.placeTask.mockResolvedValue(answer("node-a"));
    const placed = await resolveAutoPlacement(new QueryClient(), { projectId: 3, providerId: "x" });
    expect(placed.nodeId).toBeNull();
  });

  it("refuses, saying why, when no machine can take it", async () => {
    mocks.placeTask.mockResolvedValue(answer(null));
    const sending = resolveAutoForSend(new QueryClient(), { projectId: 3, providerId: "x" });
    await expect(sending).rejects.toBeInstanceOf(PlacementBlockedError);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "No machine can take this conversation: laptop (offline) · devbox (offline). Pick a machine instead.",
      { scope: { projectId: 3 } },
    );
  });

  it("refuses without a provider", async () => {
    await expect(
      resolveAutoForSend(new QueryClient(), { projectId: 3, providerId: undefined }),
    ).rejects.toThrow("Pick an agent");
    expect(mocks.placeTask).not.toHaveBeenCalled();
  });
});
