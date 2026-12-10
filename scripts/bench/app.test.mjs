import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { identityOf, killLeft, quitApp, rememberTree, resetUserData, treeOf } from "./lib/app.mjs";
import { startNative } from "./lib/native.mjs";

const APP = "/Applications/Bench.app";
const root = { pid: 100, ppid: 1, started: 1_000, path: `${APP}/Contents/MacOS/Bench` };
const reused = {
  pid: 100,
  ppid: 1,
  started: 9_000,
  path: "/Applications/Other.app/Contents/MacOS/Other",
};
const reusedChild = { pid: 101, ppid: 100, started: 9_100, path: "/usr/bin/other-helper" };

/** A native helper double that answers `procs` with `procs` and records the rest. */
const fakeNative = (procs) => {
  const calls = [];
  return {
    calls,
    call: async (cmd, args) => (
      calls.push({ cmd, ...args }),
      cmd === "procs" ? { procs } : { ok: true }
    ),
  };
};

test("resetUserData leaves the userData of a running bench app alone", () => {
  const running = {
    pid: 4242,
    path: "/tmp/apps/abc/Cadencr Bench.app/Contents/MacOS/Cadencr Bench",
  };
  assert.throws(() => resetUserData([running]), /pid 4242/);
});

test("treeOf skips a process that reuses the root pid, and its children", () => {
  assert.deepEqual(treeOf([reused, reusedChild], root, APP), []);
  assert.deepEqual(
    treeOf([root, { pid: 102, ppid: 100, started: 1_100, path: "/bin/sh" }], root, APP).map(
      identityOf,
    ),
    ["100@1000", "102@1100"],
  );
});

test("rememberTree keeps the launch identity when a later scan sees the pid reused", () => {
  const seen = new Map();
  rememberTree(seen, [root], root, APP);
  rememberTree(seen, [reused, reusedChild], root, APP);
  assert.deepEqual([...seen.values()], [root]);
});

test("quitApp sends Quit with the launch identity, not a bare pid", async () => {
  const native = fakeNative([]);
  const quit = await quitApp({ native, root, seen: new Map([[identityOf(root), root]]) });
  assert.equal(quit.clean, true);
  assert.deepEqual(native.calls[0], { cmd: "terminate", pid: 100, started: 1_000 });
});

/** A real process to aim at; `started` comes from the double, as the helper would report it. */
function sleeper(t) {
  const child = spawn("sleep", ["30"]);
  t.after(() => child.kill("SIGKILL"));
  return child;
}

test("killLeft never signals a process that reuses a recorded pid", async (t) => {
  const child = sleeper(t);
  const recorded = { pid: child.pid, started: 1_000, path: "/bin/sleep" };
  const native = fakeNative([{ ...recorded, started: 2_000 }]);
  assert.deepEqual(await killLeft(native, new Map([[identityOf(recorded), recorded]])), []);
  assert.equal(child.exitCode ?? child.signalCode, null);
  assert.equal(process.kill(child.pid, 0), true);
});

test("killLeft ends a recorded process still running under its identity", async (t) => {
  const child = sleeper(t);
  const recorded = { pid: child.pid, started: 1_000, path: "/bin/sleep" };
  const exited = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
  const killed = await killLeft(
    fakeNative([recorded]),
    new Map([[identityOf(recorded), recorded]]),
  );
  assert.deepEqual(killed, [`${child.pid} sleep`]);
  assert.equal(await exited, "SIGKILL");
});

const hasSwift = process.platform === "darwin" && spawnSync("swiftc", ["--version"]).status === 0;

test(
  "the native helper refuses to quit a pid whose start time differs",
  { skip: !hasSwift },
  async (t) => {
    const child = sleeper(t);
    const native = startNative(path.join(os.tmpdir(), "cadencr-bench-test"));
    t.after(() => native.close());
    const { procs } = await native.call("procs");
    const proc = procs.find((entry) => entry.pid === child.pid);
    const refused = await native.call("terminate", {
      pid: proc.pid,
      started: proc.started + 5_000,
    });
    assert.deepEqual([refused.ok, refused.reason], [false, "not the launched process"]);
    const bare = await native.call("terminate", { pid: proc.pid });
    assert.equal(bare.reason, "not the launched process");
    // Same identity: the check passes (a plain process has no Quit event, so ok stays false).
    const matched = await native.call("terminate", { pid: proc.pid, started: proc.started });
    assert.equal(matched.reason, undefined);
  },
);
