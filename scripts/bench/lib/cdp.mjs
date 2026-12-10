// Minimal CDP client for the measured app's main window (Node 22 WebSocket).
// CDP is setup and observation only: timed keys come from the native helper.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "./log.mjs";

const PROBE_SOURCE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "page-probe.js"),
  "utf8",
);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const nowMs = () => performance.timeOrigin + performance.now();

async function listTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) throw new Error(`CDP /json/list answered ${response.status}`);
  return response.json();
}

const isMainWindow = (target) =>
  target.type === "page" && /\/renderer\/index\.html(#.*)?$/.test(target.url.split("?")[0]);

/**
 * Polls a DevTools (or Node inspector) endpoint until a target matches; the
 * error names the last reason it did not.
 */
export async function waitForTarget(port, timeoutMs, match, { pollMs = 10, what = "target" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = "no matching target";
  while (Date.now() < deadline) {
    try {
      const target = (await listTargets(port)).find(match);
      if (target) return target;
      last = "no matching target";
    } catch (error) {
      // The endpoint is not up yet: keep polling until the deadline.
      last = error.message;
    }
    await sleep(pollMs);
  }
  throw new Error(`no ${what} on port ${port} within ${timeoutMs} ms (${last})`);
}

/** Polls until the main window's page target exists. */
export const waitForMainTarget = (port, timeoutMs, pollMs = 10) =>
  waitForTarget(port, timeoutMs, isMainWindow, { pollMs, what: "Cadencr main window" });

function openSocket(url) {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(socket), { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP socket failed")), { once: true });
  });
}

/** A page session: `send`, `evaluate`, and `on(method, fn)` for events. */
export async function connectPage(target) {
  const socket = await openSocket(target.webSocketDebuggerUrl);
  let nextId = 0;
  const pending = new Map();
  const handlers = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method) {
      for (const handler of handlers.get(message.method) ?? []) handler(message.params);
      return;
    }
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (!waiter) return;
    if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
    else waiter.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const waiter of pending.values()) waiter.reject(new Error("CDP socket closed"));
    pending.clear();
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) {
        reject(new Error(`${method}: CDP socket closed`));
        return;
      }
      nextId += 1;
      pending.set(nextId, { resolve, reject, method });
      socket.send(JSON.stringify({ id: nextId, method, params }));
    });
  const on = (method, handler) => {
    handlers.set(method, [...(handlers.get(method) ?? []), handler]);
    return () =>
      handlers.set(
        method,
        (handlers.get(method) ?? []).filter((h) => h !== handler),
      );
  };
  const evaluate = async (expression, options = {}) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      ...options,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`page threw: ${detail}`);
    }
    return result.result.value;
  };
  return { send, on, evaluate, close: () => socket.close() };
}

/** Installs the DOM probe now and in every later document of this page. */
export async function installProbe(page) {
  // Without the Runtime domain enabled, a binding added while the page is
  // still loading can miss its document: the probe then reports nothing and
  // every wait times out, while the app is on screen and typable.
  await page.send("Runtime.enable");
  await page.send("Runtime.addBinding", { name: "__cbench" });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE_SOURCE });
  await page.evaluate(PROBE_SOURCE);
  const binding = await page.evaluate("typeof window.__cbench");
  if (binding !== "function") throw new Error(`the __cbench binding is missing (${binding})`);
}

/** Offset to add to page times to get harness times, from the round trip with the least delay. */
export async function clockOffset(page, samples = 8) {
  let best = { rtt: Infinity, offset: 0 };
  for (let index = 0; index < samples; index += 1) {
    const sent = nowMs();
    const pageNow = await page.evaluate("performance.timeOrigin + performance.now()");
    const received = nowMs();
    if (received - sent < best.rtt) {
      best = { rtt: received - sent, offset: (sent + received) / 2 - pageNow };
    }
  }
  return best;
}

let watchIds = 0;

/**
 * Arms a page watch and resolves with its first report, or rejects after
 * `timeoutMs`. CDP evaluations run in order: one sent after this one runs once
 * the watch is armed.
 */
export function watchOnce(page, spec, timeoutMs) {
  watchIds += 1;
  const id = watchIds;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      // Disarm it in the page too (only if still armed): a watch left armed keeps working through the next tests.
      page
        .evaluate(`window.__cbenchDisarm(${id})`)
        .catch((error) => log(`disarming the ${spec.kind} watch: ${error.message}`));
      reject(new Error(`no ${spec.kind} report within ${timeoutMs} ms`));
    }, timeoutMs);
    const off = page.on("Runtime.bindingCalled", ({ name, payload }) => {
      if (name !== "__cbench") return;
      const message = JSON.parse(payload);
      if (message.kind !== spec.kind) return;
      clearTimeout(timer);
      off();
      resolve(message);
    });
    page.evaluate(`window.__cbenchWatch(${JSON.stringify({ ...spec, id })})`).catch((error) => {
      clearTimeout(timer);
      off();
      reject(error);
    });
  });
}

/** Collects every report of `kind` until `stop()` is called. */
export function collect(page, kind) {
  const reports = [];
  const off = page.on("Runtime.bindingCalled", ({ name, payload }) => {
    if (name !== "__cbench") return;
    const message = JSON.parse(payload);
    if (message.kind === kind) reports.push(message);
  });
  return {
    reports,
    stop: () => {
      off();
      return reports;
    },
  };
}

/** API call from the renderer: Electron's main process adds the service credential. */
export function api(page, method, apiPath, body) {
  const init = JSON.stringify({
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return page.evaluate(`(async () => {
    const { baseUrl } = await window.cadencr.runtimeConfig();
    const response = await fetch(baseUrl + ${JSON.stringify(apiPath)}, ${init});
    const text = await response.text();
    if (!response.ok) throw new Error(response.status + " " + text.slice(0, 300));
    return text ? JSON.parse(text) : null;
  })()`);
}
