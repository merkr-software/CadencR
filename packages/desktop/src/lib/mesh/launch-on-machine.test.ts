// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CloneJob, Feature, Project } from "@/api/generated";
import type { FirstPromptPayload } from "./launch-on-machine";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useLaunchMachineStore } from "@/stores/launch-machine-store";

const mocks = vi.hoisted(() => ({
  getMachineClient: vi.fn(),
  refreshMachineSnapshot: vi.fn(),
  deleteFeature: vi.fn(),
  getPortableSettings: vi.fn(),
  getLaunchOrigin: vi.fn(),
  listProjects: vi.fn(),
  closeFeatureSession: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { info: mocks.toastInfo, error: mocks.toastError } }));

vi.mock("./machine-registry", () => ({
  getMachineClient: mocks.getMachineClient,
  refreshMachineSnapshot: mocks.refreshMachineSnapshot,
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  deleteFeature: mocks.deleteFeature,
  getPortableSettings: mocks.getPortableSettings,
  getLaunchOrigin: mocks.getLaunchOrigin,
  getListProjectsQueryOptions: () => ({ queryKey: ["/api/projects"], queryFn: mocks.listProjects }),
}));
vi.mock("@/components/project-feature-navigation", () => ({
  closeFeatureSession: mocks.closeFeatureSession,
  removeFeatureFromCachedLists: vi.fn(),
}));

const { cancelLaunch, launchOnMachine } = await import("./launch-on-machine");
const { takeFirstPrompt } = await import("./pending-first-prompt");

const LOCAL_PROJECT = {
  id: 3,
  name: "app",
  path: "/Users/me/app",
  origin_url: "git://127.0.0.1:19418/app.git",
  origin_identity: "127.0.0.1/app",
} as Project;
const REMOTE_PROJECT = { id: 42, name: "app", path: "/data/app" } as Project;
const NOT_FOUND = () =>
  Promise.reject(
    Object.assign(new Error("404"), { isAxiosError: true, response: { status: 404 } }),
  );
const RUNNING = { job_id: "job-1", status: "running", progress: {}, destination: "/d" } as CloneJob;

/** A start stopped in its clone, its next poll held until `finish` answers it. */
function cloningMachine(extra: Record<string, () => Promise<unknown>> = {}) {
  let finish: (job: CloneJob) => void = () => undefined;
  const client = machineClient({
    "GET /api/projects/by-origin": NOT_FOUND,
    "POST /api/projects/clone": async () => RUNNING,
    "GET /api/projects/clone-jobs/job-1": () =>
      new Promise<CloneJob>((resolve) => (finish = resolve)),
    ...extra,
  });
  mocks.getMachineClient.mockReturnValue(client);
  mocks.getPortableSettings.mockResolvedValue({ settings: {} });
  return { client, finish: (job: CloneJob) => finish(job) };
}

async function untilCloning(): Promise<void> {
  await vi.waitFor(() =>
    expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({
      phase: { kind: "cloning" },
    }),
  );
}

function machineClient(routes: Record<string, () => Promise<unknown>>) {
  // As axios does: a request made with a cancelled signal is not sent.
  const call = (method: string) =>
    vi.fn((url: string, ...rest: unknown[]) => {
      const aborted = rest.some(
        (arg) => (arg as { signal?: AbortSignal } | undefined)?.signal?.aborted === true,
      );
      if (aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
      const route = routes[`${method} ${url}`];
      return route ? route() : Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
  return {
    nodeId: "node-b",
    baseUrl: "https://b",
    get: call("GET"),
    post: call("POST"),
    put: call("PUT"),
    delete: call("DELETE"),
  };
}

function seedRegistry(features: Partial<Feature>[] = []): void {
  useMachineRegistryStore.setState({
    ...INITIAL_MACHINE_REGISTRY,
    selfId: "node-a",
    peerIds: ["node-b"],
    machines: {
      "node-b": { nodeId: "node-b", name: "devbox" } as never,
    },
    snapshots: {
      "node-b": { projects: [], features: features as Feature[], fetchedAt: 0, cached: false },
    },
  });
}

function context(open = vi.fn(async () => undefined)) {
  return { featureId: 5, projectId: 3, queryClient: new QueryClient(), open };
}

const PAYLOAD = {
  text: "fix the bug",
  attachments: [
    { base64: "aGk=", fileName: "a.png", kind: "image" as const, mimeType: "image/png" },
  ],
  choice: { backendMode: "new" as const, baseBranch: null },
  selection: { providerId: "claude_code", modelId: "haiku" },
  settings: {
    permissionMode: "plan" as const,
    accessMode: "default" as const,
    thinkingEffort: "high",
  },
};

beforeEach(() => {
  localStorage.clear();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.listProjects.mockResolvedValue([LOCAL_PROJECT]);
  mocks.getLaunchOrigin.mockResolvedValue(LOCAL_PROJECT);
  mocks.deleteFeature.mockResolvedValue(undefined);
  useLaunchMachineStore.setState({ targets: {}, starts: {} });
  seedRegistry([{ uuid: "uuid-99" }]);
});

describe("launchOnMachine", () => {
  it("starts on the machine, hands it the first prompt, opens it there and drops the empty local one", async () => {
    const client = machineClient({
      "GET /api/projects/by-origin": async () => REMOTE_PROJECT,
      "POST /api/features": async () => ({ id: 99 }),
      "GET /api/features/99": async () => ({ id: 99, uuid: "uuid-99" }),
    });
    mocks.getMachineClient.mockReturnValue(client);
    const ctx = context();
    await launchOnMachine("node-b", PAYLOAD, ctx);
    expect(ctx.open).toHaveBeenCalledWith("node-b", "uuid-99");
    expect(takeFirstPrompt("ws-remote-node-b-99")).toEqual({
      messageUuid: expect.stringMatching(/^[0-9a-f-]{36}$/),
      text: "fix the bug",
      options: {
        attachments: PAYLOAD.attachments,
        branchSetup: { kind: "new_worktree", baseBranch: null },
      },
      selection: PAYLOAD.selection,
      settings: PAYLOAD.settings,
    });
    expect(mocks.deleteFeature).toHaveBeenCalledWith(5);
    expect(mocks.closeFeatureSession).toHaveBeenCalledWith(5);
    expect(useLaunchMachineStore.getState().starts[5]).toBeUndefined();
  });

  it("keeps why Auto chose the machine on the conversation there", async () => {
    const placement = {
      node_id: "node-b",
      name: "devbox",
      reasons: ["has_project" as const, "less_loaded" as const],
      decided_at: "2026-12-11T10:00:00.000Z",
    };
    const client = machineClient({
      "GET /api/projects/by-origin": async () => REMOTE_PROJECT,
      "POST /api/features": async () => ({ id: 99 }),
      "PUT /api/features/99/settings": async () => ({ success: true }),
      "GET /api/features/99": async () => ({ id: 99, uuid: "uuid-99" }),
    });
    mocks.getMachineClient.mockReturnValue(client);
    await launchOnMachine("node-b", PAYLOAD, { ...context(), placement });
    expect(client.put).toHaveBeenCalledWith("/api/features/99/settings", {
      key: "placement",
      value: JSON.stringify(placement),
    });
  });

  it("keeps the failure for the composer's card and rejects so the draft comes back", async () => {
    const client = machineClient({
      "GET /api/projects/by-origin": () => Promise.reject(new Error("boom")),
    });
    mocks.getMachineClient.mockReturnValue(client);
    // The project list still has the origin the folder had before.
    mocks.listProjects.mockResolvedValue([{ ...LOCAL_PROJECT, origin_identity: "old.host/app" }]);
    const ctx = context();
    await expect(launchOnMachine("node-b", PAYLOAD, ctx)).rejects.toThrow();
    expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({
      status: "failed",
      nodeId: "node-b",
      machineName: "devbox",
      // The host of the origin the launch read from the folder.
      host: "127.0.0.1",
    });
    expect(ctx.open).not.toHaveBeenCalled();
    expect(mocks.deleteFeature).not.toHaveBeenCalled();
  });

  it("fails at once when the machine has no client (offline, refused)", async () => {
    mocks.getMachineClient.mockReturnValue(null);
    await expect(launchOnMachine("node-b", PAYLOAD, context())).rejects.toThrow();
    expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({ status: "failed" });
  });

  it("cancels a running clone on its machine; the job's cancelled answer ends the start", async () => {
    const running = {
      job_id: "job-1",
      status: "running",
      progress: {},
      destination: "/d",
    } as CloneJob;
    let finish: (job: CloneJob) => void = () => undefined;
    const client = machineClient({
      "GET /api/projects/by-origin": () =>
        Promise.reject(
          Object.assign(new Error("404"), { isAxiosError: true, response: { status: 404 } }),
        ),
      "POST /api/projects/clone": async () => running,
      "GET /api/projects/clone-jobs/job-1": () =>
        new Promise<CloneJob>((resolve) => (finish = resolve)),
      "DELETE /api/projects/clone-jobs/job-1": async () => ({}),
    });
    mocks.getMachineClient.mockReturnValue(client);
    mocks.getPortableSettings.mockResolvedValue({ settings: {} });
    const started = launchOnMachine("node-b", PAYLOAD, context());
    await vi.waitFor(() =>
      expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({
        phase: { kind: "cloning" },
      }),
    );
    await cancelLaunch(5);
    // The poll that will read the job's answer is out.
    await vi.waitFor(() =>
      expect(client.get).toHaveBeenCalledWith("/api/projects/clone-jobs/job-1", expect.anything()),
    );
    expect(client.delete).toHaveBeenCalledWith("/api/projects/clone-jobs/job-1");
    expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({ cancelling: true });
    finish({
      ...running,
      status: "cancelled",
      error: { code: "cancelled", message: "", hint: "", raw_output: "", git_command: "" },
    } as CloneJob);
    await expect(started).rejects.toThrow();
    expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({
      status: "failed",
      error: { code: "cancelled" },
      // The clone's hints speak of "this machine": the title says which one.
      text: { title: expect.stringMatching(/^devbox: /) },
    });
  });

  it("abandons the start when Cancel came as the clone ended there", async () => {
    const { client, finish } = cloningMachine({
      "DELETE /api/projects/clone-jobs/job-1": async () => ({}),
    });
    const started = launchOnMachine("node-b", PAYLOAD, context());
    await untilCloning();
    await cancelLaunch(5);
    await vi.waitFor(() =>
      expect(client.get).toHaveBeenCalledWith("/api/projects/clone-jobs/job-1", expect.anything()),
    );
    finish({ ...RUNNING, status: "succeeded", project: REMOTE_PROJECT } as CloneJob);
    // The conversation is not created: its request goes out with a cancelled signal.
    await expect(started).rejects.toMatchObject({ name: "AbortError" });
    expect(useLaunchMachineStore.getState().starts[5]).toBeUndefined();
  });

  it("abandons the start here when the machine does not take the cancel", async () => {
    const { client } = cloningMachine({
      "DELETE /api/projects/clone-jobs/job-1": () => Promise.reject(new Error("offline")),
    });
    const started = launchOnMachine("node-b", PAYLOAD, context());
    await untilCloning();
    await cancelLaunch(5);
    await expect(started).rejects.toThrow();
    expect(client.delete).toHaveBeenCalledWith("/api/projects/clone-jobs/job-1");
    expect(useLaunchMachineStore.getState().starts[5]).toBeUndefined();
  });

  const KEY_STORAGE = "cadencr:launch-key:5:machine:node-b";

  /** The launch key the last launch to node-b sent with its create. */
  function sentKey(client: ReturnType<typeof machineClient>): string {
    const creates = client.post.mock.calls.filter(([url]) => url === "/api/features");
    return (creates.at(-1)?.[1] as { launch_key: string }).launch_key;
  }

  /** A start held in its "opening" step: the machine's list never shows the conversation. */
  async function untilOpening(payload: FirstPromptPayload = PAYLOAD) {
    seedRegistry([]);
    const client = machineClient({
      "GET /api/projects/by-origin": async () => REMOTE_PROJECT,
      "POST /api/features": async () => ({ id: 99 }),
      "GET /api/features/99": async () => ({ id: 99, uuid: "uuid-99" }),
    });
    mocks.getMachineClient.mockReturnValue(client);
    const ctx = context();
    const outcome = launchOnMachine("node-b", payload, ctx).catch((caught: unknown) => caught);
    await vi.waitFor(() =>
      expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({
        phase: { kind: "opening" },
      }),
    );
    const key = sentKey(client);
    return { client, ctx, outcome, key, discardUrl: `/api/features/by-launch-key/${key}` };
  }

  it("keeps the conversation there when its list is slow to show it: another client may use it", async () => {
    vi.useFakeTimers();
    try {
      const { client, ctx, outcome } = await untilOpening();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await outcome).toBeInstanceOf(Error);
      expect(client.delete).not.toHaveBeenCalled();
      expect(takeFirstPrompt("ws-remote-node-b-99")).toBeNull();
      expect(ctx.open).not.toHaveBeenCalled();
      expect(useLaunchMachineStore.getState().starts[5]).toMatchObject({
        status: "failed",
        text: { hint: expect.stringContaining("It stays on that machine") },
      });
      // Sending again finds that conversation by the same key.
      expect(localStorage.getItem(KEY_STORAGE)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends again under the same key, unless the branch choice changed: that is another launch", async () => {
    vi.useFakeTimers();
    try {
      const first = await untilOpening();
      await vi.advanceTimersByTimeAsync(10_000);
      await first.outcome;
      const same = await untilOpening();
      await vi.advanceTimersByTimeAsync(10_000);
      await same.outcome;
      expect(same.key).toBe(first.key);
      const elsewhere = await untilOpening({
        ...PAYLOAD,
        choice: { backendMode: "skip", checkout: null },
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await elsewhere.outcome;
      expect(elsewhere.key).not.toBe(first.key);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancelled while opening, removes it by its launch key (kept there if a prompt was sent)", async () => {
    const { client, outcome, discardUrl } = await untilOpening();
    (client.delete as ReturnType<typeof vi.fn>).mockImplementation(async () => ({}));
    await cancelLaunch(5);
    expect(await outcome).toMatchObject({ name: "AbortError" });
    expect(client.delete).toHaveBeenCalledWith(discardUrl);
    expect(client.delete).not.toHaveBeenCalledWith("/api/features/99");
    expect(useLaunchMachineStore.getState().starts[5]).toBeUndefined();
  });

  it("tells that a cancelled conversation stays when another client already sent a prompt in it", async () => {
    const { client, outcome } = await untilOpening();
    (client.delete as ReturnType<typeof vi.fn>).mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error("409"), {
          isAxiosError: true,
          response: { status: 409, data: { code: "FEATURE_LAUNCH_IN_USE" } },
        }),
      ),
    );
    await cancelLaunch(5);
    await outcome;
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("stays on the other machine"),
    );
    expect(mocks.toastError).not.toHaveBeenCalled();
    // Sending again starts another conversation, never the one that client uses.
    expect(localStorage.getItem(KEY_STORAGE)).toBeNull();
  });

  it("keeps the launch key when the cancel's discard got no answer: sending again finds it", async () => {
    const { client, outcome, key } = await untilOpening();
    (client.delete as ReturnType<typeof vi.fn>).mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error("Network Error"), { isAxiosError: true, code: "ERR_NETWORK" }),
      ),
    );
    await cancelLaunch(5);
    await outcome;
    expect(mocks.toastError).toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(KEY_STORAGE) ?? "null")).toMatchObject({ key });
  });

  it("keeps using a launch key an older build kept, then records what it makes", async () => {
    vi.useFakeTimers();
    try {
      const older = "0b9c1f6e-2d3a-4e5b-8c7d-6e5f4a3b2c1d";
      localStorage.setItem(KEY_STORAGE, JSON.stringify(older));
      const { outcome, key } = await untilOpening();
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;
      expect(key).toBe(older);
      expect(JSON.parse(localStorage.getItem(KEY_STORAGE) ?? "null")).toMatchObject({
        key: older,
        madeFor: expect.any(String),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
