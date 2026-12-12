import assert from "node:assert/strict";
import { pressKey } from "../isolated-qa/cdp.mjs";
import { api, cancellation, connect, disconnect, events, gate, until } from "./driver.mjs";
import {
  isAlive,
  isSameProcess,
  readProcessTable,
  stopRunProcesses,
  collectRunProcesses,
} from "../isolated-qa/processes.mjs";
import { startStack } from "../isolated-qa/up.mjs";

const active = (state) => api(state, "restart-continuations/active-work");
async function sessions(state, feature) {
  return (await api(state, `features/${feature.id}/agent-state`)).sessions;
}
const history = async (state, feature) => (await sessions(state, feature))[0];

export function transcript(text, name) {
  onceInOrder(
    text,
    ["probe", "begin", "middle", "end"].map((part) => part + "-" + name),
  );
}

function onceInOrder(text, parts) {
  let index = -1;
  for (const part of parts) {
    assert.equal(text.split(part).length, 2, "expected one " + part);
    assert(text.indexOf(part) > index, "wrong order at " + part);
    index = text.indexOf(part);
  }
}

const quitMarker = "Stopped when you quit Cadencr";
const historyFailure =
  /Couldn't load this conversation's history|Could not refresh conversation history/;

export function quitHistory(text, savedSessions) {
  assert.doesNotMatch(text, historyFailure);
  onceInOrder(text, ["probe-quit", "begin-quit", quitMarker]);
  assert.equal(savedSessions.length, 1, "expected one quit session");
  const [saved] = savedSessions;
  assert.equal(saved.status, "paused");
  assert.deepEqual(
    saved.blocks.map(({ type, content }) => (type === "turn_summary" ? [type] : [type, content])),
    [
      ["user_message", "probe-quit"],
      ["text", "begin-quit"],
      ["turn_interrupted", "quit"],
      ["turn_summary"],
    ],
  );
}

async function completed({ state, ui }, feature, name) {
  await ui.see("end-" + name);
  const saved = await until("finished " + name, async () => {
    if (await ui.visible('[data-workspace-slot="active"] [aria-label="Stop agent"]')) return false;
    const session = await history(state, feature);
    return session?.status === "completed" && session;
  });
  transcript(await ui.body(), name);
  transcript(saved.blocks.map((b) => b.content).join(" "), name);
  const starts = events(state).filter((e) => e.prompt === "probe-" + name);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].cwd, feature.cwd);
  return starts[0];
}

export async function firstStream(ctx) {
  const {
    state,
    ui,
    features: { first, stop },
  } = ctx;
  await ui.select(first);
  await ui.see("Project folder");
  await until("first session initialized", () => history(state, first));
  async function choose(from, to, provider, model) {
    await ui.press(
      `[data-workspace-slot="active"] button[data-state="closed"]:has(img[alt="${from}"])`,
    );
    await ui.press(`[role="dialog"] [cmdk-item][aria-label="${to}"]`);
    await until(provider + " " + model, async () => {
      const f = await api(state, "features/" + first.id);
      return (
        f.runtime_provider === provider &&
        f.model_session === model &&
        !(await ui.visible('[role="dialog"]'))
      );
    });
  }
  await choose("QA model", "Opus", "claude_code", "opus");
  await choose("Opus", "Alternate", "codex_cli", "qa-alt");
  const release = gate(state, first, "first");
  await ui.send("first");
  await ui.select(stop);
  assert(!(await ui.body()).includes("begin-first"));
  await ui.select(first);
  await ui.see("begin-first");
  assert(!(await ui.body()).includes("end-first"));
  await release();
  assert.equal((await completed(ctx, first, "first")).model, "qa-alt");
}

export async function reconnect(ctx) {
  const {
    state,
    ui,
    features: { reconnect: feature },
  } = ctx;
  await ui.select(feature);
  const middle = gate(state, feature, "network"),
    end = gate(state, feature, "network-end");
  await ui.send("network");
  const online = await disconnect(ui.session, state);
  await middle();
  await until("offline delta", async () =>
    (await history(state, feature)).blocks.some((b) => b.content?.includes("middle-network")),
  );
  assert(!(await ui.body()).includes("middle-network"));
  await online();
  await ui.see("middle-network");
  await end();
  await completed(ctx, feature, "network");
  assert(ui.receivedEnd(), "expected the last delta on a new service WebSocket");
  await ui.session.send("Network.disable");
}

function worker(state, name) {
  const event = events(state).find((e) => e.event === name);
  assert(event, "missing provider event for " + name);
  const { owned } = collectRunProcesses(state.processes, state.paths, readProcessTable());
  const provider = owned.find((row) => row.pid === event.pid);
  const child = owned.find((row) => row.pid === event.child && row.ppid === provider?.pid);
  assert(provider && child, "expected a live run-owned provider and worker");
  console.log(name, "provider", provider.pid, "worker", child.pid);
  return { provider, child };
}

export async function stop(ctx) {
  const {
    state,
    ui,
    features: { stop, parallel },
  } = ctx;
  await ui.select(parallel);
  const release = gate(state, parallel, "parallel");
  await ui.send("parallel");
  await ui.select(stop);
  await ui.send("stop");
  const { provider, child } = worker(state, "stop");
  assert.deepEqual(
    (await active(state)).map((f) => f.feature_id).sort(),
    [parallel.id, stop.id].sort(),
  );
  assert(!(await ui.body()).includes("begin-parallel"));
  await ui.press('[data-workspace-slot="active"] [aria-label="Stop agent"]');
  await ui.see("Stopped by you");
  await until("worker exit", () => !isAlive(child));
  const commands = events(state).filter(
    (e) => e.pid === provider.pid && ["interrupt", "terminate"].includes(e.event),
  );
  assert.deepEqual(
    commands.map((e) => e.event),
    ["interrupt", "terminate"],
  );
  assert.equal(commands[1].child, child.pid);
  await until("only the second project is still working", async () => {
    const work = await active(state);
    return (
      work.length === 1 &&
      work[0].feature_id === parallel.id &&
      (await history(state, stop)).status !== "running"
    );
  });
  await ui.select(parallel);
  await ui.see("begin-parallel");
  assert(!(await ui.body()).includes("begin-stop"));
  await release();
  await completed(ctx, parallel, "parallel");
}

export async function quit(ctx) {
  const {
    state,
    ui,
    features: { quit, first },
  } = ctx;
  await ui.select(quit);
  await ui.send("quit");
  const { provider, child } = worker(state, "quit");
  const baseline = events(state);
  const starts = baseline.filter((e) => e.event === "start" && e.prompt === "probe-quit");
  assert.equal(starts.length, 1, "expected one quit turn");
  const [{ thread }] = starts;
  await pressKey(ui.session, "q", process.platform === "darwin" ? 4 : 2);
  await ui.press("text=Stop agents and quit");
  const electron = state.processes.find((p) => p.role === "electron");
  await until("voluntary Electron exit", () => !isAlive(electron), 55000);
  await until("quit stopped the provider and command", () => {
    const table = readProcessTable();
    return !isSameProcess(provider, table) && !isSameProcess(child, table);
  });
  assert.deepEqual(await active(state), []);
  ui.session.close();
  // Development Electron prepares the quit, but the service is externally supervised.
  const stopped = await stopRunProcesses(state.processes, state.paths);
  assert.equal(stopped.remaining.length, 0);
  assert.equal(stopped.killed.length, 0, "service required forced shutdown");
  state.processes = [];
  await startStack(state, {
    seed: false,
    fixtureProviders: true,
    startTimeoutSec: 180,
    signal: cancellation.signal,
  });
  ctx.ui = await connect(state);
  await ctx.ui.select(quit);
  const text = await until("quit history", async () => {
    const body = await ctx.ui.body();
    return (body.includes(quitMarker) || historyFailure.test(body)) && body;
  });
  const [saved, work] = await Promise.all([sessions(state, quit), active(state)]);
  quitHistory(text, saved);
  assert.deepEqual(work, []);
  await ctx.ui.select(first);
  await ctx.ui.see("end-first");
  transcript(await ctx.ui.body(), "first");
  // Observe another real turn after boot before ruling out a background restart.
  const release = gate(state, first, "after");
  await ctx.ui.send("after");
  await release();
  await completed(ctx, first, "after");
  assert.deepEqual(await active(state), []);
  const after = events(state).slice(baseline.length);
  assert(
    !after.some((e) => e.event === "thread/resume" && e.thread === thread),
    "quit thread resumed",
  );
  assert.deepEqual(
    after.filter((e) => e.event === "start").map((e) => e.prompt),
    ["probe-after"],
  );
}
