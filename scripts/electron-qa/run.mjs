import assert from "node:assert/strict";
import { appendFileSync, createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { screenshot } from "../isolated-qa/cdp.mjs";
import { up } from "../isolated-qa/up.mjs";
import { down } from "../isolated-qa/down.mjs";
import { agentsPageScenarios } from "./agents-page.mjs";
import { archiveScenarios } from "./archive.mjs";
import { bufferScenarios } from "./buffers.mjs";
import { conflictScenarios } from "./conflicts.mjs";
import { interactionScenarios } from "./interactions.mjs";
import { queueScenarios } from "./queue.mjs";
import { recoveryScenarios } from "./recovery.mjs";
import { cancellation, composer, connect, seed, events, until } from "./driver.mjs";
import { firstStream, reconnect, stop, quit } from "./scenarios.mjs";

const scenarios = [
  ["Switch providers and models, stream and switch conversations", firstStream],
  ["Recover a missing delta once, in order, over a new connection", reconnect],
  ["Stop a live command while a second project continues", stop],
  ["Stop agents and quit, restart both processes and verify history", quit],
  ...bufferScenarios,
  ...archiveScenarios,
  ...conflictScenarios,
  ...queueScenarios,
  ...interactionScenarios,
  ...recoveryScenarios,
  ...agentsPageScenarios,
];

async function logSummary(state) {
  for (const file of [
    join(state.paths.logs, "desktop.log"),
    join(state.paths.logs, "service.log"),
    join(state.paths.data, "cache/logs/service.log"),
  ]) {
    let errors = 0;
    for await (const line of createInterface({ input: createReadStream(file) })) {
      if (/\b(error|panic|fatal)\b/i.test(line)) errors++;
    }
    console.log(file, errors, "error lines");
  }
}

async function diagnose({ state, ui }, error) {
  console.error(error.stack);
  try {
    console.error(
      events(state).map(({ event, pid, child, model }) => ({ event, pid, child, model })),
    );
    if (ui) {
      console.error(await ui.body());
      await screenshot(ui.session, join(state.paths.screenshots, "failure.png"));
    }
  } catch (diagnostic) {
    console.error("Could not capture page:", diagnostic.message);
  }
}

async function cleanup(state) {
  const rest = await down({ target: state.runDir });
  assert.equal(rest.processes.length, 0, "processes remain after shutdown");
  assert.equal(rest.ports.length, 0, "listeners remain after shutdown");
}

export async function regression(repoRoot, options) {
  const cancel = (signal) => {
    console.error(`Received ${signal}, stopping the QA run`);
    cancellation.abort(new Error(`Interrupted by ${signal}`));
    process.exitCode = 1;
  };
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    await run(repoRoot, options);
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

async function run(repoRoot, options) {
  let features;
  const state = await up({
    repoRoot,
    options: {
      ...options,
      fixtureProviders: true,
      signal: cancellation.signal,
      beforeUi: async (state) => {
        features = await seed(state);
      },
    },
  });
  const ctx = { state, features };
  let step = "Electron startup";
  const evidence = (line) => appendFileSync(state.paths.evidence, line + "\n");
  console.log("Electron regression", state.runDir);
  try {
    writeFileSync(
      state.paths.evidence,
      `# Electron regression — ${state.runId}

${state.git.sha}${state.git.dirty ? " plus working changes" : ""} on ${state.platform.os} ${state.platform.arch}.
Development Electron and Rust service with isolated Git projects and local CLI fixtures.
Suite scope includes provider selection, streaming, reconnect, Stop, quit, editor buffers and conflicts, archive cleanup,
prompt queues, approvals, questions, history pagination, service crash recovery and the Agents page.
No packaged builds, live models or other platforms exercised by this run.

`,
    );
    ctx.ui = await connect(state);
    await until("project sidebar", () => ctx.ui.visible('[data-nav-type="project"]'));
    if ((await ctx.ui.body()).includes("Not now")) await ctx.ui.press("text=Not now");
    await until("initial conversation ready", () => ctx.ui.visible(composer));
    for (const [label, scenario] of scenarios) {
      step = label;
      console.log("RUN", step);
      await scenario(ctx);
      await ctx.ui.idle();
      console.log("PASS", step);
      evidence("- PASS " + step);
    }
  } catch (error) {
    if (!cancellation.signal.aborted) await diagnose(ctx, error);
    evidence("- FAIL " + step);
    throw error;
  } finally {
    ctx.ui?.session.close();
    try {
      await logSummary(state);
    } finally {
      await cleanup(state);
    }
  }
  evidence("- PASS No remaining processes or listeners");
}
