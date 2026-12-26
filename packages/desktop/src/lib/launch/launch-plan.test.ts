import { describe, expect, it } from "vitest";
import { createSessionLaunchState } from "@/stores/ws-launch-state";
import {
  commandWindow,
  launchAgentStage,
  launchPlace,
  leavesLaunchRecord,
  plannedSetup,
  type LaunchSetup,
  type LaunchSource,
} from "./launch-plan";

const RUN = { commands: ["pnpm i", "pnpm build", "cp .env"], startedAtMs: 1_000, endedAtMs: null };
const recordedRun = (endedAt?: number, reached?: number) =>
  JSON.stringify({
    commands: RUN.commands,
    started_at_ms: RUN.startedAtMs,
    ended_at_ms: endedAt,
    reached,
  });

const source = (patch: Partial<LaunchSource>): LaunchSource => ({
  ...createSessionLaunchState(),
  ...patch,
});
const states = (setup: LaunchSetup | null) => setup?.commands.map((command) => command.state);

describe("launchPlace", () => {
  it("is the project folder when nothing else was asked for", () => {
    expect(launchPlace(source({ launchWorkspace: "project" }), {})).toMatchObject({
      kind: "project",
      ready: true,
      setup: null,
    });
    expect(launchPlace(null, {}).kind).toBe("project");
  });

  it("knows a worktree is coming before the backend reports it", () => {
    expect(launchPlace(source({ launchWorkspace: "worktree" }), {})).toMatchObject({
      kind: "worktree",
      ready: false,
    });
  });

  it("knows it from the saved choice where another device sent the prompt", () => {
    // The branch is reserved before the worktree is made.
    const reserved = { worktree_mode: "new", worktree_branch: "feature/a" };
    expect(launchPlace(source({}), reserved, RUN.commands)).toMatchObject({
      kind: "worktree",
      ready: false,
      setup: { state: "pending" },
    });
    expect(launchPlace(source({}), { ...reserved, worktree_path: "/wt" })).toMatchObject({
      kind: "worktree",
      ready: true,
    });
    expect(launchPlace(source({ launchWorkspace: "project" }), reserved).kind).toBe("project");
  });

  it("follows the setup commands", () => {
    const place = launchPlace(
      source({
        worktreeStatus: "setup_running",
        worktreeBase: "main",
        worktreeBranch: "feature/a",
        worktreeSetupRun: RUN,
        worktreeSetupReached: 1,
      }),
      {},
    );
    expect(place).toMatchObject({ kind: "worktree", ready: true, base: "main" });
    expect(place.setup).toMatchObject({ state: "active", position: 2, startedAtMs: 1_000 });
    expect(states(place.setup)).toEqual(["done", "active", "pending"]);
  });

  it("draws the setup before its worktree is there, on as many rows as when it runs", () => {
    const planned = plannedSetup("pnpm i\n\npnpm build\n  \ncp .env\n");
    expect(planned).toEqual(RUN.commands);
    const steps = [
      source({ launchWorkspace: "worktree" }),
      source({ worktreeStatus: "creating" }),
      source({ worktreeStatus: "created" }),
    ];
    for (const step of steps) {
      const { setup } = launchPlace(step, {}, planned);
      expect(setup?.state).toBe("pending");
      expect(states(setup)).toEqual(["pending", "pending", "pending"]);
    }
    expect(launchPlace(source({ launchWorkspace: "project" }), {}, planned).setup).toBe(null);
    expect(launchPlace(source({ worktreeStatus: "ready" }), {}, planned).setup).toBe(null);
  });

  it("counts the first command as under way while the shell starts", () => {
    const { setup } = launchPlace(
      source({ worktreeStatus: "setup_running", worktreeSetupRun: RUN }),
      {},
    );
    expect(states(setup)).toEqual(["active", "pending", "pending"]);
  });

  it("shows the renamed branch and the run's end from the settings", () => {
    const place = launchPlace(
      source({
        worktreeStatus: "ready",
        worktreeBranch: "feature/provisional",
        worktreeSetupRun: RUN,
        worktreeSetupReached: 2,
      }),
      { worktree_branch: "feature/named", worktree_setup_run: recordedRun(9_000) },
    );
    expect(place.branch).toBe("feature/named");
    expect(place.setup).toMatchObject({ state: "done", durationMs: 8_000 });
  });

  it("knows how long the run took before the settings are read again", () => {
    const { setup } = launchPlace(
      source({ worktreeStatus: "ready", worktreeSetupRun: { ...RUN, endedAtMs: 6_000 } }),
      { worktree_setup_run: recordedRun() },
    );
    expect(setup).toMatchObject({ state: "done", durationMs: 5_000 });
  });

  it("does not mistake an older recorded run for the one retried", () => {
    const { setup } = launchPlace(
      source({ worktreeStatus: "setup_running", worktreeSetupRun: { ...RUN, startedAtMs: 5_000 } }),
      { worktree_setup_run: recordedRun(2_000) },
    );
    expect(setup).toMatchObject({ startedAtMs: 5_000, durationMs: null });
  });

  it("tells the same failure after a reload, from the settings alone", () => {
    const { setup } = launchPlace(null, {
      worktree_setup_step: "setup_error",
      worktree_setup_error: "exited with status 1",
      worktree_setup_run: recordedRun(4_000, 1),
    });
    expect(setup).toMatchObject({ state: "error", position: 2, error: "exited with status 1" });
    expect(states(setup)).toEqual(["done", "error", "pending"]);
  });

  it("has no setup when the project runs no command", () => {
    expect(launchPlace(source({ worktreeStatus: "ready", worktreeBase: "main" }), {}).setup).toBe(
      null,
    );
  });

  it("says why the worktree could not be made, and leaves no record of it", () => {
    const place = launchPlace(
      source({
        worktreeStatus: "create_error",
        worktreeBase: "main",
        worktreeError: "Permission denied",
      }),
      {},
    );
    expect(place).toMatchObject({ ready: false, error: "Permission denied", setup: null });
    expect(leavesLaunchRecord(place)).toBe(false);
  });

  it("follows a new branch in the project folder", () => {
    const asked = source({ launchWorkspace: "project_branch" });
    expect(launchPlace(asked, {})).toMatchObject({ kind: "project_branch", ready: false });
    const made = { ...asked, projectBranch: { created: true, base: "dev", name: "feature/b" } };
    expect(launchPlace(made, {})).toMatchObject({ ready: true, base: "dev", branch: "feature/b" });
    // The connection dropped while it was made.
    const missed = launchPlace(asked, { feature_branch: "feature/b" });
    expect(missed).toMatchObject({ ready: true, branch: "feature/b" });
  });
});

describe("leavesLaunchRecord", () => {
  it("keeps a line only for a worktree this conversation made", () => {
    const record = (settings: Record<string, string>) =>
      leavesLaunchRecord(launchPlace(null, settings));
    const ready = { worktree_setup_step: "ready", worktree_branch: "feature/a" };
    expect(record({ ...ready, worktree_forked_from: "main" })).toBe(true);
    expect(record(ready)).toBe(false);
    expect(record({})).toBe(false);
  });
});

describe("launchAgentStage", () => {
  const place = launchPlace(source({ launchWorkspace: "worktree" }), {});
  const ready = launchPlace(source({ launchWorkspace: "project" }), {});
  it("goes from the working copy to the first thought", () => {
    const at = (rest: Partial<Parameters<typeof launchAgentStage>[0]>) =>
      launchAgentStage({ place: ready, promptReceived: false, thinking: false, ...rest });
    expect(at({ place })).toBe("waiting");
    expect(at({})).toBe("starting");
    expect(at({ promptReceived: true })).toBe("reading");
    expect(at({ promptReceived: true, thinking: true })).toBe("thinking");
  });
});

describe("commandWindow", () => {
  const setup = (count: number, position: number): LaunchSetup => ({
    state: "active",
    commands: Array.from({ length: count }, (_, index) => ({ text: `${index}`, state: "pending" })),
    position,
    startedAtMs: null,
    durationMs: null,
    error: null,
  });
  const shape = (count: number, position: number) => {
    const { before, shown, after } = commandWindow(setup(count, position));
    return [before, shown.map(({ text }) => text).join(""), after];
  };
  it("shows a short list whole and keeps the current command in a long one", () => {
    expect(shape(6, 5)).toEqual([0, "012345", 0]);
    expect(shape(10, 1)).toEqual([0, "01234", 5]);
    expect(shape(10, 5)).toEqual([3, "3456", 3]);
    expect(shape(10, 10)).toEqual([5, "56789", 0]);
  });
  it.each([7, 8, 9, 12])(
    "takes as many rows from the first of %i commands to the last",
    (count) => {
      for (let position = 1; position <= count; position += 1) {
        const { before, shown, after } = commandWindow(setup(count, position));
        expect(shown.map(({ text }) => text)).toContain(`${position - 1}`);
        expect(Number(before > 0) + shown.length + Number(after > 0)).toBe(6);
        expect(before + shown.length + after).toBe(count);
      }
    },
  );
});
