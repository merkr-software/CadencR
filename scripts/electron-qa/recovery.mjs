import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { evaluate, openSession } from "../isolated-qa/cdp.mjs";
import { api, events, gate, until } from "./driver.mjs";
import { transcript } from "./scenarios.mjs";
import { checkRecovery, checkStopped, checkVisibleRecovery } from "./recovery-history.mjs";
import { restartService } from "./recovery-service.mjs";

const active = (state) => api(state, "restart-continuations/active-work");
const stopButton = '[data-workspace-slot="active"] [aria-label="Stop agent"]';

async function history(state, feature) {
  const { sessions } = await api(state, `features/${feature.id}/agent-state`);
  assert.equal(sessions.length, 1);
  return sessions[0];
}

async function stopControl({ state, ui }, feature) {
  await ui.select(feature);
  await ui.send("stop");
  await ui.press(stopButton);
  await ui.see("Stopped by you");
  await until(
    "stopped turn and its background command settled",
    async () => (await active(state)).length === 0,
  );
  const stopped = await until("durable user Stop", async () => {
    const saved = await history(state, feature);
    return (
      saved.status !== "running" &&
      saved.blocks.at(-2)?.type === "turn_interrupted" &&
      saved.blocks.at(-1)?.type === "turn_summary" &&
      saved
    );
  });
  assert(stopped.runtimeSessionId);
  assert.deepEqual(
    stopped.blocks.slice(-4, -1).map((b) => [b.type, b.content]),
    [
      ["user_message", "probe-stop"],
      ["text", "begin-stop"],
      ["turn_interrupted", ""],
    ],
  );
  return stopped;
}

async function interruptibleTurn({ state, ui }, feature) {
  await ui.select(feature);
  const marker = join(feature.cwd, ".provider-network.reached");
  assert(!existsSync(marker), "stale network checkpoint");
  const release = gate(state, feature, "network");
  await ui.send("network");
  await until("provider paused at network", () => existsSync(marker));
  const saved = await until("durable in-flight turn", async () => {
    const session = await history(state, feature);
    return (
      session.status === "running" &&
      session.runtimeSessionId &&
      session.blocks.at(-1)?.content === "begin-network" &&
      session
    );
  });
  const [detail, setting, work] = await Promise.all([
    api(state, "features/" + feature.id),
    api(state, "workspace/settings/agent_restart_resume_enabled"),
    active(state),
  ]);
  assert.equal(detail.status, "active");
  assert(setting.value == null || setting.value === "true", "restart resume disabled");
  assert.equal(saved.agentType, "session");
  assert.deepEqual(
    saved.blocks.slice(-2).map((b) => [b.type, b.content]),
    [
      ["user_message", "probe-network"],
      ["text", "begin-network"],
    ],
  );
  assert.equal(saved.blocks.filter((b) => b.content === "probe-network").length, 1);
  assert.deepEqual(
    work.map((w) => [w.feature_id, w.session_id, w.background_only]),
    [[feature.id, saved.sessionDbId, false]],
  );
  assert(existsSync(marker), "provider passed the checkpoint before the crash");
  return { saved, release };
}

async function recover(state, feature, saved) {
  const host = new URL(state.urls.service).host;
  const sockets = new Set();
  let payload;
  const monitor = await openSession(state.ports.cdp, state.urls.renderer, ({ method, params }) => {
    if (method === "Network.webSocketCreated" && new URL(params.url).host === host)
      sockets.add(params.requestId);
    if (method !== "Network.webSocketFrameReceived" || !sockets.has(params.requestId)) return;
    const text = params.response.payloadData;
    if (text.includes('"restart_continuations"')) payload ??= text;
  });
  try {
    await monitor.send("Network.enable");
    await restartService(state);
    const frame = JSON.parse(
      await until("startup report on the reconnected renderer", () => payload, 60_000),
    );
    assert.equal(frame.domain, "app");
    assert.equal(frame.action, "restart_continuations");
    const report = frame.payload;
    assert(!report.error, report.error);
    assert.deepEqual(
      report.entries.map((e) => [e.feature_id, e.session_id, e.outcome]),
      [[feature.id, saved.sessionDbId, "resumed"]],
    );
    console.log("Startup report", saved.sessionDbId, "resumed alone");
  } finally {
    monitor.close();
  }
}

async function visibleHistory(ui, last) {
  return until("active conversation showing " + last, async () => {
    const text = await evaluate(
      ui.session,
      `document.querySelector('[data-workspace-slot="active"]')?.innerText`,
    );
    return text?.includes(last) && !(await ui.visible(stopButton)) && text;
  });
}

async function serviceCrash(ctx) {
  const {
    state,
    ui,
    features: { parallel, reconnect },
  } = ctx;
  const stopped = await stopControl(ctx, reconnect);
  const { saved, release } = await interruptibleTurn(ctx, parallel);
  assert.notEqual(stopped.runtimeSessionId, saved.runtimeSessionId);
  const baseline = events(state);
  const starts = baseline.filter(
    (e) =>
      e.event === "start" && e.thread === saved.runtimeSessionId && e.prompt === "probe-network",
  );
  assert.equal(starts.length, 1);
  assert.equal(starts[0].cwd, parallel.cwd);
  await recover(state, parallel, saved);
  await release();
  const text = await visibleHistory(ui, "QA session");
  transcript(text, "parallel");
  checkVisibleRecovery(text);
  await ui.select(reconnect);
  const stoppedText = await visibleHistory(ui, "Stopped by you");
  assert.deepEqual(
    stoppedText.match(/probe-stop|begin-stop|Stopped by you|Resumed after restart/g),
    ["probe-stop", "begin-stop", "Stopped by you"],
  );
  await ui.select(parallel);
  checkVisibleRecovery(await visibleHistory(ui, "QA session"));
  await until("continuation settled", async () => (await active(state)).length === 0);
  const [after, control] = await Promise.all([history(state, parallel), history(state, reconnect)]);
  checkStopped(stopped, control);
  checkRecovery(saved, after, events(state).slice(baseline.length));
  console.log("One automatic continuation, original history preserved, user Stop preserved");
}

export const recoveryScenarios = [
  ["Resume one eligible turn after a service crash and respect a user Stop", serviceCrash],
];
