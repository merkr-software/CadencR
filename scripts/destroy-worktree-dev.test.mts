import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { devUserDataPath } from "../packages/desktop/electron/main/dev-user-data.ts";
import { destroyWorktreeDev } from "./destroy-worktree-dev.mts";
import {
  claudeScratchDirs,
  codegraphEntries,
  electronDevProfile,
  ownedQaRuns,
  processesToStop,
  runsCodeOf,
} from "./destroy-worktree-dev/targets.mts";
import { RUN_MARKER, STATE_VERSION } from "./isolated-qa/run.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const NO_DOCKER = "cadencr-test-missing-docker";

const row = (pid: number, ppid: number, command: string) => ({
  pid,
  ppid,
  pgid: pid,
  startedAt: "Sun Dec 13 10:00:00 2026",
  command,
});

const tempDir = (t: test.TestContext) => testTempDir(t, "destroy-worktree-");

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

/** A repository and one linked worktree of it. */
function checkouts(t: test.TestContext): { main: string; worktree: string } {
  const base = tempDir(t);
  const main = join(base, "main");
  mkdirSync(main);
  git(main, ["init", "-q"]);
  git(main, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "i",
  ]);
  git(main, ["worktree", "add", "-q", join(base, "wt-feature")]);
  return { main, worktree: join(base, "wt-feature") };
}

/** A stopped run's state, as `qa:up` writes it: canonical directory, no processes. */
function writeRun(target: string, repoRoot: string, runDir?: string): string {
  mkdirSync(target, { recursive: true });
  const dir = realpathSync(target);
  const state = {
    marker: RUN_MARKER,
    version: STATE_VERSION,
    runDir: runDir ?? dir,
    runId: dir.split("/").at(-1),
    repoRoot,
    status: "down",
    processes: [],
    ports: {},
  };
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return dir;
}

/** A worktree with one of everything the script releases, under throwaway roots. */
function leftovers(t: test.TestContext) {
  const { main, worktree } = checkouts(t);
  const home = tempDir(t);
  const qaRoot = tempDir(t);
  const uid = 900_000 + Math.floor(Math.random() * 99_999);
  const [scratch] = claudeScratchDirs([worktree], uid);
  t.after(() => rmSync(join("/tmp", `claude-${uid}`), { recursive: true, force: true }));

  mkdirSync(join(worktree, "scripts"));
  writeFileSync(join(worktree, "scripts", "idle.mjs"), "setInterval(() => {}, 1000);\n");
  const idle = spawn(process.execPath, [join(worktree, "scripts", "idle.mjs")], {
    stdio: "ignore",
  });
  t.after(() => idle.kill("SIGKILL"));
  mkdirSync(join(worktree, "packages", "desktop"), { recursive: true });
  writeFileSync(
    join(worktree, "packages", "desktop", ".env"),
    "CADENCR_DEV_USER_DATA_SUFFIX=wt-feature\n",
  );
  const profile = electronDevProfile("wt-feature", { platform: "darwin", env: {}, home })!;
  mkdirSync(profile, { recursive: true });
  const codegraph = join(home, ".codegraph", "daemons", "x.json");
  mkdirSync(join(home, ".codegraph", "daemons"), { recursive: true });
  writeFileSync(codegraph, JSON.stringify({ root: worktree }));
  const runs = {
    shared: writeRun(join(qaRoot, "20261213-100000-aaaaaa"), worktree),
    // An agent of this worktree ran `qa:up` from the main checkout: its run goes too.
    scratch: writeRun(join(scratch, "session", "scratchpad", "qa", "20261213-100000-bbbbbb"), main),
    other: writeRun(join(qaRoot, "20261213-100000-cccccc"), main),
  };
  const options = {
    root: worktree,
    home,
    uid,
    platform: "darwin" as const,
    env: {},
    qaRoots: [qaRoot],
    docker: NO_DOCKER,
    log: () => {},
  };
  return { idle, profile, codegraph, runs, scratch, options };
}

const exited = (child: { exitCode: number | null; signalCode: string | null }) =>
  child.exitCode !== null || child.signalCode !== null;

test("runsCodeOf matches what executes the checkout's code, not what works on its files", () => {
  const root = "/w/feature";
  const yes = [
    `${root}/target/debug/cadencr-service`,
    `node ${root}/node_modules/.bin/vitest run`,
    `/usr/bin/python3 -u ${root}/scripts/x.py`,
    `bash ${root}/scripts/linux-container.sh shell`,
    `/opt/node --liftoff-only /opt/codegraph.js serve --mcp --path ${root}`,
  ];
  const no = [
    `vim ${root}/README.md`,
    `tail -f ${root}/packages/service/service.log`,
    `claude --add-dir ${root}/packages`,
    `/bin/zsh -c cd ${root} && pnpm test`,
    `node ${root}-2/node_modules/.bin/vite`,
    `/opt/node /opt/codegraph.js serve --mcp --path ${root}-2`,
    "claude --resume abc",
  ];
  for (const command of yes) assert.equal(runsCodeOf(command, root), true, command);
  for (const command of no) assert.equal(runsCodeOf(command, root), false, command);
});

test("processesToStop spares this command's ancestors and their offspring that do not run the code", () => {
  const root = "/w/feature";
  const table = [
    row(1, 0, "/sbin/launchd"),
    row(10, 1, `node ${root}/node_modules/.bin/vitest run`),
    row(11, 10, "node worker.js"),
    row(20, 1, "claude --resume abc"),
    // This worktree's dev service started the shell running this command, and an agent beside it.
    row(100, 1, `${root}/target/debug/cadencr-service`),
    row(101, 100, "claude --resume other-project"),
    row(102, 100, "/bin/zsh -l"),
    row(103, 102, `node ${root}/scripts/destroy-worktree-dev.mts`),
    // ...and a watcher of its own, which runs the worktree's code: stopped.
    row(104, 100, `node ${root}/scripts/watch.mjs`),
  ];
  const pids = processesToStop(table, [root], 103).map((entry) => entry.pid);
  assert.deepEqual(pids, [10, 11, 104]);
});

test("electronDevProfile matches the desktop's own profile path on both platforms", () => {
  const env = { XDG_CONFIG_HOME: "/xdg" };
  assert.equal(
    electronDevProfile("Feature X_1", { platform: "darwin", env, home: "/h" }),
    devUserDataPath("/h/Library/Application Support", "Feature X_1"),
  );
  assert.equal(
    electronDevProfile("feature-x", { platform: "linux", env, home: "/h" }),
    devUserDataPath("/xdg", "feature-x"),
  );
  assert.equal(
    electronDevProfile("feature-x", { platform: "linux", env: {}, home: "/h" }),
    "/h/.config/@cadencr/desktop-dev-feature-x",
  );
  // No suffix means the shared `desktop-dev` profile: never removed.
  assert.equal(electronDevProfile(" -- ", { platform: "darwin", env, home: "/h" }), null);
  assert.equal(electronDevProfile(undefined, { platform: "darwin", env, home: "/h" }), null);
});

test("claudeScratchDirs encodes every non-alphanumeric character as a dash", () => {
  assert.deepEqual(claudeScratchDirs(["/Users/me/.cadencr/worktrees/app/feature-1"], 501), [
    "/tmp/claude-501/-Users-me--cadencr-worktrees-app-feature-1",
  ]);
});

test("codegraphEntries keeps other checkouts' entries and reports unreadable ones", (t) => {
  const home = tempDir(t);
  const dir = join(home, ".codegraph", "daemons");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "a.json"), JSON.stringify({ root: "/w/feature", pid: 1 }));
  writeFileSync(join(dir, "b.json"), JSON.stringify({ root: "/w/feature-2", pid: 2 }));
  writeFileSync(join(dir, "c.json"), "{not json");
  const skipped: string[] = [];
  assert.deepEqual(
    codegraphEntries(home, ["/w/feature"], (file) => skipped.push(file)),
    [join(dir, "a.json")],
  );
  assert.deepEqual(skipped, [join(dir, "c.json")]);
});

test("ownedQaRuns takes the checkout's shared runs and every scratchpad run, and reports invalid ones", (t) => {
  const root = tempDir(t);
  const mine = writeRun(join(root, "20261213-100000-aaaaaa"), "/w/feature");
  const other = writeRun(join(root, "20261213-100000-bbbbbb"), "/w/other");
  const inScratch = writeRun(join(root, "s", "20261213-100000-dddddd"), "/w/other");
  const copied = writeRun(join(root, "20261213-100000-cccccc"), "/w/feature", mine);
  const skipped: string[] = [];
  const owned = ownedQaRuns([mine, other, copied], [inScratch], ["/w/feature"], (dir) =>
    skipped.push(dir),
  );
  assert.deepEqual(owned, [mine, inScratch]);
  assert.deepEqual(skipped, [copied]);
});

test("destroyWorktreeDev refuses the main checkout", async (t) => {
  const { main } = checkouts(t);
  await assert.rejects(
    destroyWorktreeDev({ root: main, home: tempDir(t), log: () => {} }),
    /main checkout/,
  );
});

test("destroyWorktreeDev --dry-run lists everything and changes nothing", async (t) => {
  const { idle, profile, codegraph, runs, scratch, options } = leftovers(t);
  await new Promise((done) => setTimeout(done, 200));
  const lines: string[] = [];
  const problems = await destroyWorktreeDev({
    ...options,
    dryRun: true,
    log: (l) => lines.push(l),
  });
  assert.deepEqual(problems, []);
  for (const listed of [
    runs.shared,
    runs.scratch,
    `stop ${idle.pid} `,
    codegraph,
    profile,
    scratch,
  ]) {
    assert.ok(
      lines.some((line) => line.includes(listed)),
      `${listed} is listed`,
    );
  }
  assert.equal(exited(idle), false, "no process is signalled");
  for (const kept of [profile, codegraph, runs.shared, runs.scratch, runs.other, scratch]) {
    assert.equal(existsSync(kept), true, `${kept} is kept`);
  }
});

test("destroyWorktreeDev releases what the worktree left outside, and a second run finds nothing", async (t) => {
  const { idle, profile, codegraph, runs, scratch, options } = leftovers(t);
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(await destroyWorktreeDev(options), []);
  assert.equal(exited(idle), true, "the worktree's process is stopped");
  for (const gone of [profile, codegraph, runs.shared, runs.scratch, scratch]) {
    assert.equal(existsSync(gone), false, `${gone} is removed`);
  }
  assert.equal(existsSync(runs.other), true, "another checkout's shared QA run is kept");

  const lines: string[] = [];
  assert.deepEqual(await destroyWorktreeDev({ ...options, log: (line) => lines.push(line) }), []);
  assert.deepEqual(lines, ["docker not installed: no volume to check"]);
});

test("destroyWorktreeDev keeps a scratchpad whose QA run it could not stop", async (t) => {
  const { scratch, options } = leftovers(t);
  const bogus = writeRun(
    join(scratch, "s", "20261213-100000-eeeeee"),
    options.root,
    "/elsewhere/x",
  );
  const problems = await destroyWorktreeDev(options);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /^Claude scratchpads: kept .* still holds QA runs/);
  assert.equal(existsSync(bogus), true);
});

test("destroyWorktreeDev finds a QA run nested deep in a scratchpad", async (t) => {
  const { scratch, options } = leftovers(t);
  const deep = writeRun(
    join(scratch, "s", "scratchpad", "tmp.x", "qa", "runs", "20261213-100000-ffffff"),
    options.root,
  );
  assert.deepEqual(await destroyWorktreeDev(options), []);
  assert.equal(existsSync(deep), false);
  assert.equal(existsSync(scratch), false);
});

test("destroyWorktreeDev leaves a scratchpad and a profile another checkout shares", async (t) => {
  const { main, worktree } = checkouts(t);
  const home = tempDir(t);
  const uid = 900_000 + Math.floor(Math.random() * 99_999);
  t.after(() => rmSync(join("/tmp", `claude-${uid}`), { recursive: true, force: true }));
  // `wt_feature` encodes to the same scratchpad as `wt-feature`, and shares its profile suffix.
  const twin = join(main, "..", "wt_feature");
  git(main, ["worktree", "add", "-q", twin]);
  for (const checkout of [worktree, twin]) {
    mkdirSync(join(checkout, "packages", "desktop"), { recursive: true });
    writeFileSync(
      join(checkout, "packages", "desktop", ".env"),
      "CADENCR_DEV_USER_DATA_SUFFIX=wt-feature\n",
    );
  }
  const [scratch] = claudeScratchDirs([worktree], uid);
  const run = writeRun(
    join(scratch!, "s", "scratchpad", "20261213-100000-gggggg"),
    realpathSync(twin),
  );
  const profile = electronDevProfile("wt-feature", { platform: "darwin", env: {}, home })!;
  mkdirSync(profile, { recursive: true });
  const lines: string[] = [];
  const options = {
    root: worktree,
    home,
    uid,
    platform: "darwin" as const,
    env: {},
    qaRoots: [tempDir(t)],
    docker: NO_DOCKER,
  };
  assert.deepEqual(await destroyWorktreeDev({ ...options, log: (line) => lines.push(line) }), []);
  for (const kept of [scratch!, run, profile])
    assert.equal(existsSync(kept), true, `${kept} is kept`);
  assert.ok(lines.some((line) => line.startsWith(`skip ${scratch}`)));
  assert.ok(lines.some((line) => line.startsWith(`skip ${profile}`)));
});
