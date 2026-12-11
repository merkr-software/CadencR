import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { click, clickablePoint, evaluate, openSession, typeText } from "../isolated-qa/cdp.mjs";
import { qaApi, waitFor } from "../isolated-qa/stack.mjs";
import { createScratchProject } from "../isolated-qa/up.mjs";

// One suite per CLI process. A cancelled wait must unwind through the run's cleanup.
export const cancellation = new AbortController();
export const until = (label, probe, timeoutMs = 18_000) =>
  waitFor(label, probe, { timeoutMs, signal: cancellation.signal });

export function api(state, path, method = "GET", data) {
  return qaApi(state.urls.service, state.token)(method, "/api/" + path, data);
}

export async function seed(state) {
  const other = join(state.paths.app, "second");
  createScratchProject(other);
  const projects = [
    state.project,
    await api(state, "projects", "POST", { name: "qa-second", path: other }),
  ];
  await api(state, "workspace/settings/sidebar_expanded_projects", "PUT", {
    value: JSON.stringify(projects.map((p) => p.id)),
  });
  for (const project of projects) {
    await api(state, `projects/${project.id}/settings`, "PUT", {
      key: "default_worktree_mode",
      value: "skip",
    });
  }
  async function feature(title, index = 0) {
    const { id } = await api(state, "features", "POST", {
      project_id: projects[index].id,
      title,
      worktree_mode: "skip",
    });
    return { id, title, cwd: index ? other : state.paths.project };
  }
  return {
    first: await feature("First conversation"),
    stop: await feature("Cancel a command"),
    reconnect: await feature("Network recovery"),
    quit: await feature("Voluntary quit"),
    parallel: await feature("Parallel project", 1),
  };
}

export function events(state) {
  return readFileSync(join(state.paths.bin, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function gate(state, feature, name) {
  const path = join(feature.cwd, ".provider-" + name);
  writeFileSync(path + ".armed", "", { flag: "wx" });
  return async () => {
    await until("provider checkpoint " + name, () => existsSync(path + ".reached"));
    assert(
      !events(state).some((e) => e.event === "expired" && e.checkpoint === name),
      "expired checkpoint " + name,
    );
    unlinkSync(path + ".reached");
  };
}

export async function connect(state) {
  // Only enable Network during the cut. Keep request IDs, never headers or payloads.
  const sockets = new Set();
  const host = new URL(state.urls.service).host;
  let receivedEnd = false;
  const session = await openSession(state.ports.cdp, state.urls.renderer, ({ method, params }) => {
    if (method === "Network.webSocketCreated" && new URL(params.url).host === host) {
      sockets.add(params.requestId);
    }
    if (
      method === "Network.webSocketFrameReceived" &&
      sockets.has(params.requestId) &&
      params.response.payloadData.includes("end-network")
    )
      receivedEnd = true;
  });
  const read = (expression) => evaluate(session, expression);
  const body = () => read("document.body.innerText");
  const visible = (selector) =>
    read(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);
  const see = (text) =>
    until(text, () => read(`document.body.innerText.includes(${JSON.stringify(text)})`));
  async function press(selector) {
    await until(selector, () => clickablePoint(session, selector));
    await click(session, selector);
  }
  const input = '[data-workspace-slot="active"] [aria-label="Message to the agent"]';
  async function select(feature) {
    await press(`[data-nav-type="feature"][data-nav-id="${feature.id}"]`);
    await until(feature.title, () =>
      read(
        `document.querySelector('[data-workspace-slot="active"] [data-feature-header]')?.innerText.includes(${JSON.stringify(feature.title)})`,
      ),
    );
    await until("composer", () => visible(input));
  }
  async function send(name) {
    await press(input);
    await typeText(session, "probe-" + name);
    await press('[data-workspace-slot="active"] [aria-label="Send message"]:enabled');
    await see("begin-" + name);
    await until("live Stop button", () =>
      visible('[data-workspace-slot="active"] [aria-label="Stop agent"]'),
    );
  }
  return { session, body, see, press, select, send, visible, receivedEnd: () => receivedEnd };
}

// Disconnect only the real service sockets, keeping CDP and Vite attached.
export async function disconnect(session, state) {
  const network = (offline) =>
    session.send("Network.emulateNetworkConditions", {
      offline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  await session.send("Network.enable");
  await network(true);
  const { result } = await session.send("Runtime.evaluate", {
    expression: "WebSocket.prototype",
    objectGroup: "qa",
  });
  const { objects } = await session.send("Runtime.queryObjects", {
    prototypeObjectId: result.objectId,
    objectGroup: "qa",
  });
  const closed = await session.send("Runtime.callFunctionOn", {
    objectId: objects.objectId,
    arguments: [{ value: new URL(state.urls.service).host }],
    functionDeclaration: `async function(host) {
      const sockets = this.filter(s=>new URL(s.url).host===host && s.readyState===1);
      await Promise.all(sockets.map(s=>new Promise(resolve=>{
        s.addEventListener("close",()=>resolve(),{once:true});
        s.close();
      })));
      return sockets.length;
    }`,
    awaitPromise: true,
    returnByValue: true,
  });
  await session.send("Runtime.releaseObjectGroup", { objectGroup: "qa" });
  assert(closed.result.value > 0, "no open service sockets");
  return () => network(false);
}
