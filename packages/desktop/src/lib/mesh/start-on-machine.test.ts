import { AxiosError, AxiosHeaders } from "axios";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { CloneJob, LaunchOrigin, Project } from "@/api/generated";
import type { MachineClient } from "./machine-client";
import {
  remoteLaunchSetup,
  startOnMachine,
  StartOnMachineError,
  type StartPhase,
} from "./start-on-machine";

const LOCAL_PROJECT = {
  id: 7,
  origin_url: "git://127.0.0.1:19418/app.git",
  origin_identity: "127.0.0.1/app",
};
const REMOTE_PROJECT = { id: 42, name: "app", path: "/data/projects/app" } as Project;
const KEY = "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
/** No answer at all: the connection dropped or the request timed out. */
const LOST = (): Promise<never> => Promise.reject(new AxiosError("Network Error", "ERR_NETWORK"));
const NEW_WORKTREE = remoteLaunchSetup({ backendMode: "new", baseBranch: null });

function httpError(status: number, data: unknown = {}): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError("failed", String(status), undefined, undefined, {
    status,
    statusText: "",
    headers,
    config: { headers },
    data,
  });
}

function job(status: CloneJob["status"], extra: Partial<CloneJob> = {}): CloneJob {
  return {
    job_id: "job-1",
    status,
    destination: "/data/projects/app",
    identity: "127.0.0.1/app",
    remote_url: LOCAL_PROJECT.origin_url,
    progress: { phase: "receiving", done: 1, total: 2, received_bytes: 10, bytes_per_second: 5 },
    ...extra,
  } as CloneJob;
}

interface FakeMachine {
  client: MachineClient;
  /** The origin read on this machine, as `GET /api/mesh/projects/{id}/origin` answers. */
  readOrigin: Mock<(projectId: number, signal: AbortSignal) => Promise<LaunchOrigin>>;
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
}

function fakeMachine(routes: {
  byOrigin: () => Promise<unknown>;
  clone?: () => Promise<unknown>;
  polls?: (() => Promise<unknown>)[];
  checkout?: () => Promise<unknown>;
  /** `POST /api/features`, one answer per call. */
  creates?: (() => Promise<unknown>)[];
  /** `GET /api/features/by-launch-key/{key}`. */
  lookup?: () => Promise<unknown>;
  origin?: LaunchOrigin;
}): FakeMachine {
  const readOrigin = vi.fn(
    async (_projectId: number, _signal: AbortSignal): Promise<LaunchOrigin> =>
      routes.origin ?? LOCAL_PROJECT,
  );
  const creates = [...(routes.creates ?? [])];
  const polls = [...(routes.polls ?? [])];
  const get = vi.fn((url: string) => {
    if (url === "/api/projects/by-origin") return routes.byOrigin();
    if (url.startsWith("/api/projects/clone-jobs/")) {
      const next = polls.shift();
      return next ? next() : Promise.reject(new Error("no more polls"));
    }
    if (url === "/api/features/99") return Promise.resolve({ id: 99, uuid: "uuid-99" });
    if (url === `/api/features/by-launch-key/${KEY}`)
      return routes.lookup?.() ?? Promise.reject(new Error("no lookup"));
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  const post = vi.fn((url: string) => {
    if (url === "/api/projects/clone") return routes.clone?.() ?? Promise.reject(new Error("no"));
    if (url === "/api/features") return creates.shift()?.() ?? Promise.resolve({ id: 99 });
    if (url === "/api/git/checkout") return routes.checkout?.() ?? Promise.resolve({});
    return Promise.reject(new Error(`unexpected POST ${url}`));
  });
  const del = vi.fn(async () => ({}));
  const client = {
    nodeId: "node-b",
    baseUrl: "https://b",
    get,
    post,
    delete: del,
    socket: () => ({ url: "wss://b/ws", protocols: [] }),
  } as unknown as MachineClient;
  return { client, readOrigin, get, post, del };
}

function run(machine: FakeMachine, setup = NEW_WORKTREE, signal = new AbortController().signal) {
  const phases: StartPhase["kind"][] = [];
  const reports: StartPhase[] = [];
  const waits: number[] = [];
  const exportSettings = vi.fn(async () => ({ settings: { branch_prefix: "rle/" } }));
  const promise = startOnMachine(
    { project: LOCAL_PROJECT, setup, launchKey: KEY },
    {
      client: machine.client,
      exportSettings,
      readOrigin: machine.readOrigin,
      wait: async (ms) => {
        waits.push(ms);
      },
    },
    (phase) => {
      phases.push(phase.kind);
      reports.push(phase);
    },
    signal,
  );
  return { promise, phases, reports, waits, exportSettings };
}

describe("startOnMachine", () => {
  it("creates the conversation in the project the machine already has", async () => {
    const machine = fakeMachine({ byOrigin: async () => REMOTE_PROJECT });
    const { promise, phases, exportSettings } = run(machine);
    await expect(promise).resolves.toEqual({
      featureId: 99,
      uuid: "uuid-99",
      projectId: 42,
      projectPath: "/data/projects/app",
    });
    expect(machine.get).toHaveBeenCalledWith("/api/projects/by-origin", {
      params: { identity: "127.0.0.1/app" },
      signal: expect.any(AbortSignal),
    });
    expect(machine.post).toHaveBeenCalledWith(
      "/api/features",
      {
        project_id: 42,
        type: "ws-session",
        worktree_mode: null,
        reuse_branch: null,
        launch_branch: { kind: "new_worktree", base: null },
        launch_key: KEY,
      },
      expect.anything(),
    );
    expect(exportSettings).not.toHaveBeenCalled();
    expect(phases).toEqual(["finding", "creating"]);
  });

  it("clones a missing project with this project's settings, then creates the conversation", async () => {
    const machine = fakeMachine({
      byOrigin: () => Promise.reject(httpError(404)),
      clone: async () => job("running"),
      polls: [
        async () => job("running"),
        async () => job("succeeded", { project: REMOTE_PROJECT }),
      ],
    });
    const { promise, phases, exportSettings } = run(machine);
    await expect(promise).resolves.toMatchObject({ featureId: 99, projectId: 42 });
    expect(exportSettings).toHaveBeenCalledWith(7, expect.any(AbortSignal));
    expect(machine.post).toHaveBeenCalledWith(
      "/api/projects/clone",
      { remote_url: LOCAL_PROJECT.origin_url, settings: { settings: { branch_prefix: "rle/" } } },
      expect.anything(),
    );
    // The second poll changed nothing to show: reported once.
    expect(phases).toEqual(["finding", "exporting", "cloning", "creating"]);
  });

  it("reports a clone's progress when it moves, and backs off while the machine does not answer", async () => {
    const moved = { ...job("running").progress, done: 2 };
    const machine = fakeMachine({
      byOrigin: () => Promise.reject(httpError(404)),
      clone: async () => job("running"),
      polls: [
        () => Promise.reject(httpError(502)),
        () => Promise.reject(httpError(502)),
        async () => job("running", { progress: moved }),
        async () => job("succeeded", { project: REMOTE_PROJECT }),
      ],
    });
    const { promise, reports, waits } = run(machine);
    await promise;
    const cloning = reports.flatMap((phase) => (phase.kind === "cloning" ? [phase] : []));
    expect(cloning.map((phase) => [phase.job.progress.done, phase.trackingLost])).toEqual([
      [1, false],
      [1, true],
      [2, false],
    ]);
    expect(waits).toEqual([500, 1000, 2000, 500]);
  });

  it("removes the conversation it created there when a later step fails", async () => {
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      checkout: () => Promise.reject(httpError(409)),
    });
    const failure = await run(
      machine,
      remoteLaunchSetup({ backendMode: "skip", checkout: "dev" }),
    ).promise.catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(StartOnMachineError);
    expect(machine.del).toHaveBeenCalledWith(`/api/features/by-launch-key/${KEY}`);
  });

  it.each([
    [
      "CHECKOUT_UNCOMMITTED_CHANGES",
      "The project's folder on that machine has uncommitted changes",
    ],
    ["CHECKOUT_AGENT_WORKING", "An agent is working in the project's folder on that machine"],
    [
      "GIT_LOCAL_CHANGES_CONFLICT",
      "Files in the project's folder on that machine block switching it to that branch",
    ],
  ])("says why the machine refused to switch its folder (%s)", async (code, title) => {
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      checkout: () => Promise.reject(httpError(409, { error: "refused there", code })),
    });
    const failure = await run(
      machine,
      remoteLaunchSetup({ backendMode: "skip", checkout: "dev" }),
    ).promise.catch((caught: unknown) => caught);
    if (!(failure instanceof StartOnMachineError)) throw failure;
    expect(failure.text?.title).toBe(title);
    expect(failure.text?.hint).toContain("Nothing was switched there");
    expect(machine.del).toHaveBeenCalledWith(`/api/features/by-launch-key/${KEY}`);
  });

  it.each([
    ["MESH_BASE_UNRESOLVED", "The base branch is not on that machine"],
    ["MESH_PROJECT_NO_COMMIT", "The project has no commit on that machine"],
    [
      "MESH_BRANCH_CHECKED_OUT",
      "The branch is checked out in the project's folder on that machine",
    ],
    ["MESH_WORKTREE_PATH_TAKEN", "The folder for this branch's worktree is taken on that machine"],
    ["MESH_WORKTREE_MISSING", "The branch's worktree was deleted on that machine"],
    ["MESH_PROJECT_FOLDER_MISSING", "The project's folder is gone on that machine"],
  ])("says why the machine refused what the first prompt would make (%s)", async (code, title) => {
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      creates: [() => Promise.reject(httpError(409, { error: "refused there", code }))],
    });
    const failure = await run(
      machine,
      remoteLaunchSetup({ backendMode: "new", baseBranch: "gone" }),
    ).promise.catch((caught: unknown) => caught);
    if (!(failure instanceof StartOnMachineError)) throw failure;
    expect(failure.text?.title).toBe(title);
    expect(failure.text?.hint).toContain("Nothing was created there");
    // The machine's own words stay in the details.
    expect(failure.error.raw_output).toContain("refused there");
    expect(machine.post).toHaveBeenCalledWith(
      "/api/features",
      expect.objectContaining({ launch_branch: { kind: "new_worktree", base: "gone" } }),
      expect.anything(),
    );
    // It created nothing there: nothing to look up or delete.
    expect(machine.get).not.toHaveBeenCalledWith(
      `/api/features/by-launch-key/${KEY}`,
      expect.anything(),
    );
    expect(machine.del).not.toHaveBeenCalled();
  });

  it("keeps a clone's typed error, and creates nothing", async () => {
    const error = {
      code: "host_unreachable",
      detail: "connection_refused",
      message: "unreachable",
      hint: "",
      raw_output: "fatal: unable to connect",
      git_command: "git clone",
    };
    const machine = fakeMachine({
      byOrigin: () => Promise.reject(httpError(404)),
      clone: async () => job("running"),
      polls: [async () => job("failed", { error } as Partial<CloneJob>)],
    });
    const failure = await run(machine).promise.catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(StartOnMachineError);
    expect((failure as StartOnMachineError).error.code).toBe("host_unreachable");
    expect(machine.post).not.toHaveBeenCalledWith(
      "/api/features",
      expect.anything(),
      expect.anything(),
    );
  });

  it("ends on a cancelled clone with the clone's own cancelled error", async () => {
    const cancelled = { code: "cancelled", message: "", hint: "", raw_output: "", git_command: "" };
    const machine = fakeMachine({
      byOrigin: () => Promise.reject(httpError(404)),
      clone: async () => job("running"),
      polls: [async () => job("cancelled", { error: cancelled } as Partial<CloneJob>)],
    });
    const failure = (await run(machine).promise.catch(
      (caught: unknown) => caught,
    )) as StartOnMachineError;
    expect(failure.error.code).toBe("cancelled");
  });

  it("refuses a project without an origin before calling the machine", async () => {
    const machine = fakeMachine({ byOrigin: async () => REMOTE_PROJECT });
    const failure = await startOnMachine(
      { project: LOCAL_PROJECT, setup: NEW_WORKTREE, launchKey: KEY },
      {
        client: machine.client,
        exportSettings: vi.fn(),
        readOrigin: async () => ({ origin_url: null, origin_identity: null }),
        wait: async () => undefined,
      },
      () => undefined,
      new AbortController().signal,
    ).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(StartOnMachineError);
    expect(machine.get).not.toHaveBeenCalled();
  });

  it("finds and clones the repository the project's folder names now, not the listed one", async () => {
    const moved = {
      origin_url: "git://127.0.0.1:19418/moved.git",
      origin_identity: "127.0.0.1/moved",
    };
    const machine = fakeMachine({
      origin: moved,
      byOrigin: () => Promise.reject(httpError(404)),
      clone: async () => job("succeeded", { project: REMOTE_PROJECT }),
    });
    await expect(run(machine).promise).resolves.toMatchObject({ projectId: 42 });
    expect(machine.readOrigin).toHaveBeenCalledWith(7, expect.any(AbortSignal));
    expect(machine.get).toHaveBeenCalledWith("/api/projects/by-origin", {
      params: { identity: "127.0.0.1/moved" },
      signal: expect.any(AbortSignal),
    });
    expect(machine.post).toHaveBeenCalledWith(
      "/api/projects/clone",
      expect.objectContaining({ remote_url: moved.origin_url }),
      expect.anything(),
    );
  });

  it("reports any other failed request as a generic card", async () => {
    const machine = fakeMachine({ byOrigin: () => Promise.reject(httpError(500)) });
    const failure = (await run(machine).promise.catch(
      (caught: unknown) => caught,
    )) as StartOnMachineError;
    expect(failure).toBeInstanceOf(StartOnMachineError);
    expect(failure.text?.title).toBe("The conversation could not start on this machine");
  });

  it("checks the picked branch out there for an On branch start", async () => {
    const machine = fakeMachine({ byOrigin: async () => REMOTE_PROJECT });
    await run(machine, remoteLaunchSetup({ backendMode: "skip", checkout: "dev" })).promise;
    expect(machine.post).toHaveBeenCalledWith(
      "/api/features",
      expect.objectContaining({ worktree_mode: "skip" }),
      expect.anything(),
    );
    expect(machine.post).toHaveBeenCalledWith(
      "/api/git/checkout",
      { project_id: 42, feature_id: 99, branch: "dev", refuse_work_in_progress: true },
      expect.anything(),
    );
  });
});

describe("remoteLaunchSetup", () => {
  it("maps each composer choice to the other machine's API", () => {
    expect(remoteLaunchSetup({ backendMode: "reuse", reuseBranch: "feat" })).toEqual({
      worktreeMode: "reuse",
      reuseBranch: "feat",
      checkout: null,
      branchSetup: { kind: "worktree" },
      launchBranch: { kind: "branch_worktree" },
    });
    expect(remoteLaunchSetup({ backendMode: "project_branch", base: "main" })).toMatchObject({
      branchSetup: { kind: "project_branch", base: "main" },
      launchBranch: { kind: "project_branch", base: "main" },
    });
    expect(remoteLaunchSetup({ backendMode: "new", baseBranch: "main" })).toMatchObject({
      branchSetup: { kind: "new_worktree", baseBranch: "main" },
      launchBranch: { kind: "new_worktree", base: "main" },
    });
    expect(remoteLaunchSetup({ backendMode: "skip", checkout: null })).toMatchObject({
      worktreeMode: "skip",
      checkout: null,
      branchSetup: undefined,
      launchBranch: { kind: "project_folder" },
    });
  });
});

describe("startOnMachine, when the machine's answer is lost", () => {
  const featurePosts = (machine: FakeMachine) =>
    machine.post.mock.calls.filter(([url]) => url === "/api/features");

  it("takes the conversation the launch key made instead of making another", async () => {
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      creates: [LOST],
      lookup: async () => ({ id: 99, uuid: "uuid-99" }),
    });
    await expect(run(machine).promise).resolves.toMatchObject({ featureId: 99 });
    expect(featurePosts(machine)).toHaveLength(1);
  });

  it("sends it again under the same key only when the key made none", async () => {
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      creates: [LOST],
      lookup: () => Promise.reject(httpError(404, { code: "FEATURE_LAUNCH_KEY_UNKNOWN" })),
    });
    await expect(run(machine).promise).resolves.toMatchObject({ featureId: 99 });
    const posts = featurePosts(machine);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.[1]).toMatchObject({ launch_key: KEY });
  });

  it("says so, and sends nothing again, when the machine cannot tell (an older build)", async () => {
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      creates: [LOST],
      lookup: () => Promise.reject(httpError(404)),
    });
    const failure = (await run(machine).promise.catch(
      (caught: unknown) => caught,
    )) as StartOnMachineError;
    expect(failure).toBeInstanceOf(StartOnMachineError);
    expect(failure.text?.title).toBe(
      "The other machine did not say whether it created the conversation",
    );
    expect(featurePosts(machine)).toHaveLength(1);
  });

  it("deletes what a request cancelled mid-way made there", async () => {
    const controller = new AbortController();
    const machine = fakeMachine({
      byOrigin: async () => REMOTE_PROJECT,
      creates: [
        () => {
          controller.abort();
          return Promise.reject(new AxiosError("canceled", "ERR_CANCELED"));
        },
      ],
    });
    await expect(run(machine, NEW_WORKTREE, controller.signal).promise).rejects.toBeDefined();
    // By its key: the machine deletes it only while nobody sent a prompt in it.
    expect(machine.del).toHaveBeenCalledWith(`/api/features/by-launch-key/${KEY}`);
  });
});
