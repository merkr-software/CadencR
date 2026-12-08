// The Bare CLI control, measured on this machine so CadencR's numbers can be
// normalized against ADEMark's control (A1 0.77 s, A5 873 MB, B1 72.7K).
// - B1/B3: one `claude` per repetition (a new terminal tab in ADEMark), every
//   request captured.
// - A5: five idle `claude` sessions after `replay:seed`, agents group only
//   (ADEMark adds the terminal app, Ghostty, which is not part of this bench).
// - A1: CLI start to the probe echoed in its input line (no terminal launch).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { nowMs } from "./cdp.mjs";
import { READY, TERMINAL_ENV, startCli } from "./cli.mjs";
import { benchEnv, createHome } from "./home.mjs";
import { log } from "./log.mjs";
import { startNative } from "./native.mjs";
import { startProxy } from "./proxy.mjs";
import { startReplay } from "./replay.mjs";
import { agentMatcher, between, median, startSampler, toMb, waitSettled } from "./sampler.mjs";
import { PROMPT_TASKS, loadPrompt, runPromptRep } from "./track-b.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PROBE = "ademarkqz";
const CLI_READY_MS = 60_000;

/** Skips the one-time bypass-permissions warning, as on ADEMark's signed-in account. */
function acceptBypass(home) {
  writeFileSync(
    path.join(home, ".claude", "settings.json"),
    `${JSON.stringify({ skipDangerousModePermissionPrompt: true }, null, 2)}\n`,
  );
}

function bareHome({ root, ademark, name }) {
  const created = createHome({ root, name, ademarkDir: ademark.dir });
  acceptBypass(created.home);
  return created;
}

/** New thread = a new `claude` in the arena; send = type the prompt and Enter. */
function bareDriver({ arena, env }) {
  let cli = null;
  return {
    newThread: async () => {
      await cli?.stop();
      cli = startCli({ cwd: arena, env });
      await cli.waitFor(READY, CLI_READY_MS);
      await sleep(300);
    },
    send: async (prompt) => {
      cli.write(prompt.trim());
      await sleep(200);
      cli.write("\r");
    },
    close: async () => cli?.stop(),
  };
}

/** B1 or B3 for the control: `reps` repetitions, one capture proxy for the block. */
export async function bareTokens({ root, ademark, test, reps, dir, certs, token, prices }) {
  const task = PROMPT_TASKS[test];
  const prompt = loadPrompt(ademark.dir, task.id);
  const { home, arena } = bareHome({ root, ademark, name: `bare-${test}` });
  mkdirSync(dir, { recursive: true });
  const proxy = await startProxy({ dir, mode: "capture", certs });
  const env = benchEnv({
    home,
    extra: {
      ...TERMINAL_ENV,
      CLAUDE_CODE_OAUTH_TOKEN: token,
      HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
      NODE_EXTRA_CA_CERTS: certs.ca,
      NODE_USE_SYSTEM_CA: "1",
    },
  });
  const driver = bareDriver({ arena, env });
  const results = [];
  try {
    for (let rep = 1; rep <= reps; rep += 1) {
      log(`bare ${test} rep ${rep}/${reps}`);
      results.push(await runPromptRep({ driver, proxy, dir, prompt, capS: task.capS, prices }));
    }
  } finally {
    log("closing the CLI");
    await driver.close();
    log("stopping the proxy");
    await proxy.stop();
  }
  return results;
}

/** A5 for the control: five idle CLIs that each answered `replay:seed`. */
export async function bareWeighIn({ root, ademark, dir, token, claudeBinary }) {
  const { home, arena } = bareHome({ root, ademark, name: "bare-A" });
  mkdirSync(dir, { recursive: true });
  const replay = await startReplay({ ademarkDir: ademark.dir, dir });
  const proxy = await startProxy({ dir, mode: "replay", upstream: replay.url });
  const env = benchEnv({
    home,
    extra: {
      ...TERMINAL_ENV,
      CLAUDE_CODE_OAUTH_TOKEN: token,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.port}`,
    },
  });
  const clis = [];
  try {
    for (let index = 0; index < 5; index += 1) {
      const cli = startCli({ cwd: arena, env });
      clis.push(cli);
      await cli.waitFor(READY, CLI_READY_MS);
      const mark = cli.output().length;
      cli.write("replay:seed");
      await sleep(200);
      cli.write("\r");
      await cli.waitFor(/Seeded\./, 60_000, mark);
    }
    return await sampleClis({ root, clis, claudeBinary });
  } finally {
    await Promise.all(clis.map((cli) => cli.stop()));
    await proxy.stop();
    await replay.stop();
  }
}

/** Settles, then a 60 s window over the five CLI trees (they are all `agents`). */
async function sampleClis({ root, clis, claudeBinary }) {
  const native = startNative(root);
  const isAgent = agentMatcher(claudeBinary);
  // Each CLI is still running (it answered): its pid names it now, so read its start time here.
  const { procs } = await native.call("procs");
  const cliRoots = clis.map((cli) => procs.find((proc) => proc.pid === cli.pid));
  if (cliRoots.includes(undefined)) {
    native.close();
    throw new Error("a CLI exited before sampling");
  }
  const samplers = cliRoots.map((cliRoot) =>
    startSampler({ native, root: cliRoot, appPath: "/nonexistent", isAgent }),
  );
  try {
    const settle = await waitSettledAll(samplers);
    const from = Date.now();
    await sleep(60_000);
    const sums = mergeTicks(samplers.map((sampler) => between(sampler.ticks, from, Date.now())));
    return {
      agents: toMb(median(sums.map((tick) => tick.agents))),
      "agent-count": median(sums.map((tick) => tick.agentCount)),
      settle,
    };
  } finally {
    await Promise.all(samplers.map((sampler) => sampler.stop()));
    native.close();
  }
}

async function waitSettledAll(samplers) {
  const results = [];
  for (const sampler of samplers) results.push(await waitSettled(sampler, { capMs: 120_000 }));
  return results.every((result) => result.settled) ? "settled" : "did not settle";
}

/** Sums per-CLI ticks second by second into one series (the PTY host is not counted). */
function mergeTicks(series) {
  const bySecond = new Map();
  for (const ticks of series) {
    for (const tick of ticks) {
      const key = Math.floor(tick.t / 1000);
      const entry = bySecond.get(key) ?? { agents: 0, agentCount: 0, seen: 0 };
      entry.agents += tick.agents;
      entry.agentCount += tick.agentCount;
      entry.seen += 1;
      bySecond.set(key, entry);
    }
  }
  return [...bySecond.values()].filter((entry) => entry.seen >= series.length);
}

/**
 * A1 for the control, approached: time from starting `claude` to two probe
 * letters drawn in its input line. The terminal's own echo is off, so only the
 * CLI's drawing counts.
 */
export async function bareStart({ root, ademark, token, runs }) {
  const { home, arena } = bareHome({ root, ademark, name: "bare-A1" });
  const env = benchEnv({ home, extra: { ...TERMINAL_ENV, CLAUDE_CODE_OAUTH_TOKEN: token } });
  const times = [];
  for (let run = 0; run < runs; run += 1) {
    const t0 = nowMs();
    const cli = startCli({ cwd: arena, env, noEcho: true });
    let typed = 0;
    const timer = setInterval(
      () => {
        if (typed < PROBE.length) cli.write(PROBE[typed]);
        typed += 1;
      },
      50 * (0.8 + Math.random() * 0.4),
    );
    try {
      const ready = await cli.waitFor(/[>❯]\s?(ad|de|em|ma|ar|rk|kq|qz)/, CLI_READY_MS, 0);
      times.push((ready - t0) / 1000);
    } finally {
      clearInterval(timer);
      await cli.stop();
    }
    await sleep(2_000);
  }
  return times;
}
