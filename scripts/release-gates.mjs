#!/usr/bin/env node
// Where the publications of a release stand in front of their approval gate.
//
//   node scripts/release-gates.mjs [--wait gate|end] <run id or URL> ...
//
// The publish job of a tool or a plugin waits in a protected environment until
// the developer approves it. The release skill asks for every approval at once:
// `--wait gate` returns when no run is still on its way to its gate, `--wait end`
// when every run has ended, or one failed: an approval can take days, and hides
// nothing meanwhile. Both print the table to show the developer.
//
// Exit status: 0 when every run is where it was waited for (at its gate or
// succeeded; succeeded for `--wait end`), 3 when one is not, 1 when a run cannot
// be read, 2 for a wrong call. Read-only: it never approves, reruns or cancels.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { read, sleep } from "./github-api.mjs";
import { awaitsRerun, githubRun } from "./rerun-unassigned-jobs.mjs";

/** Slower for `end`: a dozen runs polled for hours share the API quota of the account. */
const POLL_MS = { gate: 30_000, end: 60_000 };
const USAGE = "usage: node scripts/release-gates.mjs [--wait gate|end] <run id or URL> ...";

/** The API path of a run, from the URL `gh workflow run` prints or a bare id. */
export function runPath(value) {
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/?$/.exec(value);
  if (url) return `repos/${url[1]}/actions/runs/${url[2]}`;
  if (/^\d+$/.test(value)) return `repos/{owner}/{repo}/actions/runs/${value}`;
  throw new Error(`not a workflow run: ${value}`);
}

/** `running` until the gate, `waiting` at it, then `succeeded` or `failed`. */
export function runState({ status, conclusion }) {
  if (status === "completed") return conclusion === "success" ? "succeeded" : "failed";
  return status === "waiting" ? "waiting" : "running";
}

const MOVING = { gate: ["running"], end: ["running", "waiting"] };
const REACHED = { gate: ["waiting", "succeeded"], end: ["succeeded"] };

/** Reads every run until none is still moving towards `goal`; once without a wait. */
export async function followGates(paths, github, { goal = "gate", wait = false } = {}) {
  for (;;) {
    const runs = await Promise.all(paths.map((path) => readRun(path, github)));
    const some = (states) => runs.some(({ state }) => states.includes(state));
    if (!wait || !some(MOVING[goal]) || (goal === "end" && some(["failed"]))) {
      const gates = await Promise.all(runs.map((run) => describe(run, github)));
      return { gates, reached: gates.every(({ state }) => REACHED[goal].includes(state)) };
    }
    await github.pause(goal);
  }
}

async function readRun(path, github) {
  const run = await github.read(path);
  let state = runState(run);
  // GitHub gave one of its jobs no runner: another attempt is on its way.
  if (state === "failed" && (await github.awaitsRerun(run, path))) state = "running";
  return { path, run, state };
}

/** What the table says of a run. Read once the wait is over, not at each poll. */
async function describe({ path, run, state }, github) {
  const gate = { title: run.display_title, url: run.html_url, state };
  if (state === "running") {
    const why = run.status === "completed" ? "no runner, about to be rerun" : run.status;
    return { ...gate, detail: `not at its gate yet (${why})` };
  }
  if (state === "succeeded") return { ...gate, detail: "succeeded" };
  if (state === "waiting") {
    const pending = await github.read(`${path}/pending_deployments`);
    const names = pending.map(({ environment }) => `\`${environment.name}\``).join(", ");
    return { ...gate, detail: names ? `waiting for approval: ${names}` : "just approved" };
  }
  const approvals = await github.read(`${path}/approvals`);
  const refused = approvals.some((approval) => approval.state === "rejected");
  return { ...gate, detail: refused ? "**refused**" : `**failed** (${run.conclusion})` };
}

/** The runs as a Markdown table, those to approve first. */
export function gatesTable(gates) {
  const order = ["waiting", "failed", "running", "succeeded"];
  const rows = gates
    .toSorted((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
    .map(({ title, url, detail }) => `| [${title}](${url}) | ${detail} |`);
  return ["| Run | State |", "| --- | --- |", ...rows].join("\n");
}

const github = {
  read,
  awaitsRerun(run, path) {
    const [repository, id] = path.split("/actions/runs/");
    return awaitsRerun(run, githubRun(id, repository));
  },
  pause: (goal) => sleep(POLL_MS[goal]),
};

async function main(argv) {
  let paths;
  let goal;
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: { wait: { type: "string" } },
      allowPositionals: true,
    });
    goal = values.wait;
    if (goal !== undefined && !Object.hasOwn(MOVING, goal)) throw new Error(`--wait ${goal}`);
    if (positionals.length === 0) throw new Error("no run given");
    paths = positionals.map(runPath);
  } catch (error) {
    console.error(`release: ${error.message}\n${USAGE}`);
    return 2;
  }
  const { gates, reached } = await followGates(paths, github, { goal, wait: goal !== undefined });
  console.log(gatesTable(gates));
  return reached ? 0 : 3;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
  }
}
