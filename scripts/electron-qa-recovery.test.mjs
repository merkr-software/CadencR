import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { runLayout } from "./isolated-qa/run.mjs";
import { serviceArgs } from "./isolated-qa/stack.mjs";
import { checkedService, checkIdentity } from "./electron-qa/recovery-service.mjs";
import {
  checkRecovery,
  checkStopped,
  checkVisibleRecovery,
} from "./electron-qa/recovery-history.mjs";

function fixture() {
  const pid = process.pid + 100;
  const paths = runLayout("/tmp/isolated qa/test");
  const ports = { service: 5011, frontend: 1401, remote: 6001 };
  const token = "private-token";
  const command = join(paths.bin, "cadencr-service");
  const service = { role: "service", pid, pgid: pid, startedAt: "first", command };
  const state = {
    status: "ready",
    surface: "electron",
    starter: { pid: process.pid },
    runDir: paths.runDir,
    paths,
    ports,
    token,
    processes: [service],
  };
  const row = {
    ...service,
    ppid: process.pid,
    command: [command, ...serviceArgs(paths, ports, token)].join(" "),
  };
  return { state, row, service };
}

test("a stale run, ambiguous service or unsafe PID is rejected before OS inspection", () => {
  const { state, service } = fixture();
  const recorded = structuredClone(state);
  assert.equal(checkedService(state, recorded), service);
  for (const change of [
    { status: "down" },
    { surface: "service" },
    { starter: { pid: 1 } },
    { ports: { ...state.ports, service: 5012 } },
    { token: "other-token" },
    { processes: [] },
    { processes: [service, service] },
  ])
    assert.throws(() => checkedService(state, { ...recorded, ...change }), assert.AssertionError);
  for (const change of [
    { role: "electron" },
    ...[-21, 0, 1, process.pid].map((pid) => ({ pid, pgid: pid })),
    { pgid: 42 },
    { command: service.command + "-other" },
  ]) {
    const bad = { ...state, processes: [{ ...service, ...change }] };
    assert.throws(() => checkedService(bad, bad), assert.AssertionError);
  }
});

test("a crash requires the exact child, start time, group, arguments and port owner", () => {
  const { state, row, service } = fixture();
  checkIdentity(state, service, service.pid, row);
  for (const change of [
    { pid: row.pid + 1 },
    { ppid: 1 },
    { pgid: 0 },
    { startedAt: "reused" },
    { command: row.command + " --unexpected" },
    { command: row.command.replace("qa.db", "other.db") },
  ]) {
    assert.throws(
      () => checkIdentity(state, service, service.pid, { ...row, ...change }),
      (error) => error instanceof assert.AssertionError && !error.message.includes(state.token),
    );
  }
  assert.throws(() => checkIdentity(state, service, service.pid, null));
  assert.throws(() => checkIdentity(state, service, service.pid + 1, row));
});

function historyFixture() {
  const thread = "crashed-thread";
  const prompt = "Cadencr restarted while you were working (test)";
  const before = {
    sessionDbId: 7,
    runtimeSessionId: thread,
    status: "running",
    blocks: [
      { type: "user_message", content: "probe-network", messageUuid: "original" },
      { type: "text", content: "begin-network" },
    ],
  };
  const after = {
    ...before,
    status: "completed",
    blocks: [
      ...structuredClone(before.blocks),
      { type: "turn_summary" },
      { type: "turn_interrupted", content: "restart" },
      {
        type: "user_message",
        content: prompt,
        messageUuid: "automatic",
        origin: { originKind: "system_generated", note: "restart_continuation" },
      },
      { type: "text", content: "__FEATURE_NAME_START__QA session__FEATURE_NAME_END__" },
      { type: "turn_summary" },
    ],
  };
  const events = [
    { event: "thread/resume", thread, pid: 8 },
    { event: "start", thread, prompt, pid: 8 },
  ];
  return { before, after, events };
}

test("a completed session alone cannot prove a single automatic continuation", () => {
  const { before, after, events } = historyFixture();
  checkRecovery(before, after, events);
  for (const change of [
    (s) => s.blocks.splice(1, 1),
    (s) => s.blocks.push(s.blocks[4]),
    (s) => (s.blocks[0].messageUuid = "new"),
    (s) => (s.blocks[3].content = "quit"),
    (s) => (s.blocks[4].origin.originKind = "user"),
    (s) => (s.blocks[4].origin.note = "agent_exit_continuation"),
    (s) => (s.blocks[4].messageUuid = "original"),
    (s) => (s.runtimeSessionId = "other"),
    (s) => s.sessionDbId++,
  ]) {
    const changed = structuredClone(after);
    change(changed);
    assert.throws(() => checkRecovery(before, changed, events), assert.AssertionError);
  }
  for (const trace of [
    events.slice(1),
    [...events, events[1]],
    [...events, { ...events[0], thread: "stopped" }],
    [events[0], { ...events[1], prompt: "probe-network" }],
  ])
    assert.throws(() => checkRecovery(before, after, trace), assert.AssertionError);
});

test("the stopped session must remain unchanged after startup", () => {
  const { before, after } = historyFixture();
  const stopped = { ...before, status: "completed" };
  checkStopped(stopped, structuredClone(stopped));
  assert.throws(() => checkStopped(stopped, after), /stopped turn gained history/);
  assert.throws(() => checkStopped(stopped, before), assert.AssertionError);
});

test("the live transcript rejects missing, duplicated, reordered or leaked deltas", () => {
  const parts = ["probe-network", "begin-network", "Resumed after restart", "QA session"];
  const text = parts.join("\n");
  checkVisibleRecovery(text);
  for (const part of parts) {
    assert.throws(() => checkVisibleRecovery(text.replace(part, "")));
    assert.throws(() => checkVisibleRecovery(text + part));
  }
  assert.throws(() => checkVisibleRecovery(parts.reverse().join("\n")));
  assert.throws(() => checkVisibleRecovery(text + " middle-network"));
});
