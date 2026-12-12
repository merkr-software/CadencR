import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { electronFixtureArgs, waitFor } from "./isolated-qa/stack.mjs";
import { createRunDir, newRunId } from "./isolated-qa/run.mjs";
import { installProviders } from "./electron-qa/fixtures.mjs";
import { quitHistory, transcript } from "./electron-qa/scenarios.mjs";

test("only Linux fixture launches move Chromium shared memory off /dev/shm", () => {
  assert.deepEqual(electronFixtureArgs(false, "linux"), []);
  assert.deepEqual(electronFixtureArgs(false, "darwin"), []);
  assert.deepEqual(electronFixtureArgs(true, "darwin"), ["--", "--disable-http-cache"]);
  assert.deepEqual(electronFixtureArgs(true, "linux"), [
    "--",
    "--disable-http-cache",
    "--disable-dev-shm-usage",
  ]);
});

function fixtureRun(t) {
  const root = mkdtempSync(join(tmpdir(), "qa fixture "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const layout = createRunDir(root, newRunId());
  installProviders(layout);
  return layout;
}

test("both test CLIs work in a private run with no provider credentials", (t) => {
  const layout = fixtureRun(t);
  const settings = JSON.parse(readFileSync(join(layout.settings, "settings.json"), "utf8"));
  for (const cli of ["codex", "claude"]) {
    const binary = settings[cli + "_cli_path"];
    assert.equal(binary, join(layout.bin, cli));
    const version = spawnSync(binary, ["--version"], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: layout.app },
    });
    assert.equal(version.status, 0, version.stderr);
    assert.match(version.stdout, new RegExp(cli, "i"));
  }
  const idle = spawnSync(settings.codex_cli_path, [], {
    input: JSON.stringify({ id: 42, method: "turn/interrupt", params: { turnId: "wrong" } }) + "\n",
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: layout.app },
    timeout: 5000,
  });
  assert.equal(idle.status, 0, idle.stderr);
  assert.equal(JSON.parse(idle.stdout).error.code, -32600);
  writeFileSync(join(layout.settings, "settings.json"), "existing");
  const events = join(layout.bin, "events.jsonl");
  writeFileSync(events, "prior event");
  assert.throws(() => installProviders(layout), /EEXIST/);
  assert.equal(readFileSync(events, "utf8"), "prior event");
  assert.equal(readFileSync(join(layout.settings, "settings.json"), "utf8"), "existing");
});

test("a completed history turn cannot silently accept the next prompt as steering", (t) => {
  const layout = fixtureRun(t);
  const requests = [
    { id: 1, method: "turn/start", params: { input: [{ text: "probe-history-01" }] } },
    { id: 2, method: "turn/steer", params: { input: [{ text: "probe-history-02" }] } },
  ];
  const result = spawnSync(join(layout.bin, "codex"), [], {
    input: requests.map((r) => JSON.stringify(r) + "\n").join(""),
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: layout.app },
    timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  const messages = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert(messages.some((m) => m.method === "turn/completed"));
  assert.deepEqual(messages.at(-1), {
    id: 2,
    error: { code: -32600, message: "no active turn to steer" },
  });
});

test("recovery rejects lost, duplicated and reordered transcript fragments", () => {
  const text = "probe-network begin-network middle-network end-network";
  transcript(text, "network");
  for (const token of text.split(" ")) {
    assert.throws(() => transcript(text.replace(token, ""), "network"), /expected one/);
    assert.throws(() => transcript(text + " " + token, "network"), /expected one/);
  }
  assert.throws(
    () => transcript("probe-network middle-network begin-network end-network", "network"),
    /wrong order/,
  );
});

test("quit recovery needs one stopped turn in both the renderer and the service", () => {
  const marker = "Stopped when you quit Cadencr";
  const text = `probe-quit\nbegin-quit\n${marker}`;
  const blocks = [
    { type: "user_message", content: "probe-quit" },
    { type: "text", content: "begin-quit" },
    { type: "turn_interrupted", content: "quit" },
    { type: "turn_summary", content: "{}" },
  ];
  const session = { status: "paused", blocks };
  quitHistory(text, [session]);
  for (const part of text.split("\n")) {
    assert.throws(() => quitHistory(text.replace(part, ""), [session]), /expected one/);
    assert.throws(() => quitHistory(text + "\n" + part, [session]), /expected one/);
  }
  assert.throws(() => quitHistory(`begin-quit probe-quit ${marker}`, [session]), /wrong order/);
  const failure = "Couldn't load this conversation's history\nNetwork Error\nRetry";
  assert.throws(() => quitHistory(text + "\n" + failure, [session]), /Network Error/);
  assert.throws(() => quitHistory(text, [session, session]));
  assert.throws(() => quitHistory(text, [{ ...session, status: "running" }]));
  for (const block of blocks) {
    const missing = blocks.filter((other) => other !== block);
    assert.throws(() => quitHistory(text, [{ ...session, blocks: missing }]));
    assert.throws(() => quitHistory(text, [{ ...session, blocks: [...blocks, block] }]));
  }
});

test("cancellation prevents another probe while the run is shutting down", async () => {
  const signal = AbortSignal.abort(new Error("cancelled QA"));
  let calls = 0;
  await assert.rejects(
    waitFor("startup", () => ++calls, { signal, timeoutMs: 1000 }),
    /cancelled QA/,
  );
  assert.equal(calls, 0);
});
