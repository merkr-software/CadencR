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

export async function responseJson(session, requestId) {
  const { body, base64Encoded } = await session.send("Fetch.getResponseBody", { requestId });
  return JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString() : body);
}

export const modifier = process.platform === "darwin" ? 4 : 2;
export const workspace = '[data-workspace-slot="active"]';
export const composer = workspace + ' [aria-label="Message to the agent"]';
export const sendButton = workspace + ' [aria-label="Send message"]:enabled';
export const stopButton = workspace + ' [aria-label="Stop agent"]';
export const panel = workspace + " .agent-prompt-gate-panel";
export const rail = workspace + " [data-composer-queue]";
export const dialog = '[role="dialog"]:not([data-slot="guide-card"])';

export async function conversation(state, title, project = state.project) {
  const { id } = await api(state, "features", "POST", {
    project_id: project.id,
    title,
    worktree_mode: "skip",
  });
  return { id, title, cwd: project.path };
}

export const activeWork = (state) => api(state, "restart-continuations/active-work");
export async function sessions(state, feature) {
  return (await api(state, `features/${feature.id}/agent-state`)).sessions;
}
export async function history(state, feature) {
  const saved = await sessions(state, feature);
  assert.equal(saved.length, 1, "expected one session for " + feature.title);
  return saved[0];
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
  await api(state, "workspace/settings/guides_enabled", "PUT", {
    value: "false",
  });
  for (const project of projects) {
    await api(state, `projects/${project.id}/settings`, "PUT", {
      key: "default_worktree_mode",
      value: "skip",
    });
  }
  const feature = (title, index = 0) => conversation(state, title, projects[index]);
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
  // Off every control. Sidebar rows reorder as conversations change, so a pointer
  // left on one can end up over another, whose details popover then opens on its
  // own: it is a dialog, and it covers part of the conversation.
  const parkPointer = () =>
    session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  async function selectWorkspace(
    feature,
    entry = `[data-nav-type="feature"][data-nav-id="${feature.id}"]`,
  ) {
    await press(entry);
    await parkPointer();
    const active = `${workspace}[data-workspace-session="ws-feature-${feature.id}"]`;
    await until(feature.title, () =>
      read(
        `document.querySelector('${active} [data-feature-header]')?.innerText.includes(${JSON.stringify(feature.title)})`,
      ),
    );
    return active;
  }
  async function select(feature, entry) {
    await selectWorkspace(feature, entry);
    await until("composer", () => visible(composer));
  }
  async function submit(prompt) {
    await press(composer);
    await typeText(session, prompt);
    await press(sendButton);
  }
  async function send(name) {
    await submit("probe-" + name);
    await see("begin-" + name);
    await until("live Stop button", () => visible(stopButton));
  }
  async function idle() {
    await parkPointer();
    const pending = [dialog, rail, panel, stopButton, "[data-editor-file-tab]"];
    return until("clean workspace", async () => {
      const state = await read(`(() => {
        const input = document.querySelector('${composer}');
        return {
          composer: input?.checkVisibility() ? input.innerText.trim() : null,
          pending: ${JSON.stringify(pending)}.filter(selector => document.querySelector(selector))
        };
      })()`);
      assert.deepEqual(state, { composer: "", pending: [] });
      return true;
    });
  }
  return {
    session,
    body,
    see,
    press,
    selectWorkspace,
    select,
    submit,
    send,
    idle,
    visible,
    receivedEnd: () => receivedEnd,
  };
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
