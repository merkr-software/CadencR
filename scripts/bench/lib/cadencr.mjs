// One measured CadencR session: a fresh HOME, the bench app launched through
// LaunchServices with that HOME, its sidecar checked to use the fake data root,
// the first run seeded, and helpers to drive the window over CDP.
import os from "node:os";
import path from "node:path";
import {
  attachMainWindow,
  killLeft,
  launchApp,
  psArgs,
  quitApp,
  rememberTree,
  resetUserData,
  runningBenchApps,
  seedFirstRun,
  sizeWindow,
  waitAppReady,
} from "./app.mjs";
import { api, clockOffset, installProbe, nowMs } from "./cdp.mjs";
import { benchEnv, createHome } from "./home.mjs";
import { log } from "./log.mjs";
import { freePort } from "./replay.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const COMPOSER = '[data-prompt-editor-anchor] [contenteditable="true"]';
export const PINNED_MODEL = "claude-opus-5-5";

/** Fails (after ending the tree) unless the sidecar's --db-path lies in the fake HOME. */
async function assertIsolated({ native, root, appPath, home, seen }) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const { procs } = await native.call("procs");
    rememberTree(seen, procs, root, appPath);
    const service = [...seen.values()].find(
      (proc) => path.basename(proc.path) === "cadencr-service",
    );
    if (service) {
      const args = psArgs(service.pid);
      const dbPath = /--db-path[= ](\S+)/.exec(args)?.[1] ?? "";
      if (dbPath.startsWith(`${home}/`)) return dbPath;
      await killLeft(native, seen);
      throw new Error(
        `the bench service did not get the fake HOME (db: ${dbPath || "unknown"}); stopped it`,
      );
    }
    await sleep(100);
  }
  await killLeft(native, seen);
  throw new Error("no bench service process within 30 s");
}

/** A new HOME `<root>/homes/<name>` and a forgotten Electron profile; nothing runs yet. */
export function newSession({ root, ademark, name, envExtra = {} }) {
  const homeDir = createHome({ root, name, ademarkDir: ademark.dir });
  if (homeDir.home === os.homedir())
    throw new Error("refusing to run the bench app in the real HOME");
  resetUserData();
  return { ...homeDir, env: benchEnv({ home: homeDir.home, extra: envExtra }), seen: new Map() };
}

/**
 * Launches the bench app for `session` (LaunchServices, own DevTools port,
 * plus `session.extraArgs` when set).
 * `isolation` settles once the sidecar's --db-path is checked; it rejects
 * (after ending the tree) if the service did not get the fake HOME.
 */
export async function launchSession({ native, build, session }) {
  const others = runningBenchApps((await native.call("procs")).procs);
  if (others.length) {
    throw new Error(
      `a bench app already runs (pid ${others.map((proc) => proc.pid).join(", ")}): same userData and lock`,
    );
  }
  session.cdpPort = await freePort();
  session.seen = new Map();
  const launched = await launchApp({
    native,
    build,
    env: session.env,
    cdpPort: session.cdpPort,
    extraArgs: session.extraArgs ?? [],
  });
  // The launch identity (pid and start time): every signal later checks it.
  session.root = launched.root;
  session.pid = launched.root.pid;
  session.t0 = launched.t0;
  session.page = null;
  const isolation = assertIsolated({
    native,
    root: launched.root,
    appPath: build.appPath,
    home: session.home,
    seen: session.seen,
  }).then((dbPath) => (session.dbPath = dbPath));
  return { t0: launched.t0, isolation };
}

/** Launches and waits for the isolation check before anything else. */
export async function startSession({ native, build, session }) {
  const { isolation } = await launchSession({ native, build, session });
  await isolation;
  return session;
}

/** Attaches CDP and waits for the shell; on a first run (`seed`) also seeds it and sizes the window. */
export async function prepareSession(session, { seed = false, native = null } = {}) {
  const attached = await attachMainWindow(session.cdpPort, 90_000);
  Object.assign(session, attached);
  await waitAppReady(session.page, 90_000);
  if (seed) {
    session.project = await seedFirstRun(session.page, session.arena);
    // The renderer read the settings before the seed: reload so it starts from them, as on a later launch.
    await session.page.evaluate("location.reload(), true");
    await sleep(500);
    await waitAppReady(session.page, 90_000);
    await installProbe(session.page);
    session.clock = await clockOffset(session.page);
    session.model = await pinModel(session.page);
    session.window = await sizeWindow(native, session.pid, session.page);
    if (session.window.error)
      log(`window ${session.window.width} x ${session.window.height}: ${session.window.error}`);
  }
  return session;
}

/** Conversations with an active turn or background work (what the close dialog lists). */
export const activeWork = (page) => api(page, "GET", "/api/restart-continuations/active-work");

/** Waits until no conversation is working; returns the ones still working at the deadline. */
export async function waitNoActiveWork(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let busy = await activeWork(page);
  while (busy.length && Date.now() < deadline) {
    await sleep(250);
    busy = await activeWork(page);
  }
  return busy;
}

/** Answers CadencR's "Quit Cadencr?" dialog the way a user who wants out does; true if it was shown. */
export async function confirmQuitDialog(page) {
  return page.evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((node) => node.textContent.trim() === "Stop agents and quit");
    button?.click();
    return Boolean(button);
  })()`);
}

/**
 * Quits the session's app like a user: empties the composer, lets running
 * turns end (30 s), sends Quit to its pid and answers the quit dialog if one
 * stays up. Returns `{ clean, left, busy, dialog }`.
 */
export async function quitSession({ native, build, session }) {
  const page = session.page;
  let busy = [];
  if (page) {
    await waitComposer(page, 5_000).then(
      () => clearComposer(page),
      (error) => log(`before quit: ${error.message}`),
    );
    busy = await waitNoActiveWork(page, 30_000);
  }
  const { procs } = await native.call("procs");
  rememberTree(session.seen, procs, session.root, build.appPath);
  const quit = await quitApp({
    native,
    root: session.root,
    seen: session.seen,
    // The page may already be gone with the quitting app: then there is no dialog to answer.
    onSlow: page
      ? () =>
          confirmQuitDialog(page).catch(
            (error) => (log(`quit dialog check: ${error.message}`), false),
          )
      : null,
  });
  page?.close();
  session.page = null;
  return { ...quit, busy: busy.length, dialog: quit.slow === true };
}

/** Ends a session: a user quit, then whatever of its own tree is left. */
export async function endSession({ native, build, session }) {
  let quit = { clean: false, left: [], busy: 0, dialog: false };
  try {
    quit = await quitSession({ native, build, session });
  } finally {
    const killed = quit.clean ? [] : await killLeft(native, session.seen);
    if (killed.length) log(`quit left ${killed.join(", ")}: killed`);
    session.quit = { ...quit, killed };
  }
  return session.quit;
}

/** Last-used model and effort for new conversations: Opus 5.5 at high, as ADEMark pins. */
export async function pinModel(page) {
  const catalog = await api(page, "GET", "/api/agent-catalog");
  const claude = catalog.providers.find(
    (provider) => provider.id === "claude_code" || provider.provider_id === "claude_code",
  );
  const models = claude?.models ?? [];
  // The catalog lists the CLI's aliases (`opus` resolves to claude-opus-5-5 in Claude Code 2.1.3xx);
  // Track B checks the model of every main request on the wire.
  const model =
    models.find((entry) => entry.id === PINNED_MODEL) ??
    models.find((entry) => entry.id === "opus");
  if (!model)
    throw new Error(
      `no Opus 5.5 in the Claude catalog: ${models.map((entry) => entry.id).join(", ")}`,
    );
  for (const [key, value] of [
    ["agent_runtime_session", "claude_code"],
    ["model_session", model.id],
    [`thinking_effort_model_claude_code_${model.id}`, "high"],
  ]) {
    await api(page, "PUT", `/api/workspace/settings/${encodeURIComponent(key)}`, { value });
  }
  return model.id;
}

/** A new conversation in the arena project, opened through its route (untimed setup). */
export async function openNewThread(page, projectId) {
  const feature = await api(page, "POST", "/api/features", {
    project_id: projectId,
    type: "ws-session",
  });
  await openThreadRoute(page, projectId, feature.id);
  await waitComposer(page, 30_000);
  return feature;
}

/** Opens a conversation through its route (the app redirects it to `#/ws-session/…`). */
export const openThreadRoute = (page, projectId, featureId) =>
  page.evaluate(
    `location.hash = ${JSON.stringify(`#/projects/${projectId}/features/${featureId}`)}, true`,
  );

/** Whether `hash` shows conversation `featureId` (`#/ws-session/ws-feature-<id>?…`), not one sharing its digits. */
export const isThreadRoute = (hash, featureId) =>
  hash.split("?")[0] === `#/ws-session/ws-feature-${featureId}`;

/** Waits for a visible, empty-able composer and focuses it. */
export async function waitComposer(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(`(() => {
      // Visible: a hidden pooled workspace keeps its box under visibility: hidden.
      const el = [...document.querySelectorAll(${JSON.stringify(COMPOSER)})].find((node) =>
        node.getBoundingClientRect().height > 0 && node.checkVisibility({ visibilityProperty: true }));
      if (!el) return false;
      el.focus();
      return document.activeElement === el;
    })()`);
    if (ok) return;
    await sleep(100);
  }
  const seen = await page.evaluate(`(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(COMPOSER)})];
    return { route: location.hash.split("?")[0], composers: all.length,
      visible: all.filter((node) => node.checkVisibility({ visibilityProperty: true })).length,
      active: document.activeElement?.tagName, text: document.body.innerText.slice(0, 200) };
  })()`);
  throw new Error(`no focusable composer within ${timeoutMs} ms: ${JSON.stringify(seen)}`);
}

const MODIFIERS = { alt: 1, ctrl: 2, cmd: 4, shift: 8 };
const KEYS = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  n: { key: "n", code: "KeyN", windowsVirtualKeyCode: 78 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
};

/** Presses a combo (`cmd+shift+n`, `enter`) through CDP; returns the host time it was sent. */
export async function cdpPress(page, combo) {
  const parts = combo.split("+");
  const name = parts.pop();
  const modifiers = parts.reduce((sum, part) => sum | MODIFIERS[part], 0);
  const base = KEYS[name];
  const key =
    modifiers & MODIFIERS.shift && base.key.length === 1 ? base.key.toUpperCase() : base.key;
  const t = nowMs();
  const text = modifiers ? undefined : base.text;
  await page.send("Input.dispatchKeyEvent", {
    type: text ? "keyDown" : "rawKeyDown",
    ...base,
    key,
    modifiers,
    text,
  });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...base, key, modifiers });
  return t;
}

/** Types text into the focused element through CDP, one insertText per call. */
export async function cdpType(page, text) {
  const t = nowMs();
  await page.send("Input.insertText", { text });
  return t;
}

const composerText = (page) =>
  page.evaluate("(document.activeElement?.textContent ?? '').replace(/\\u200b/g, '')");

/** Empties the focused composer like a user (Cmd+A, Backspace) and checks it is empty. */
export async function clearComposer(page) {
  if (!(await composerText(page))) return;
  const selectAll = {
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    modifiers: MODIFIERS.cmd,
    commands: ["selectAll"],
  };
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...selectAll });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...selectAll });
  await page.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    ...KEYS.backspace,
    commands: ["deleteBackward"],
  });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...KEYS.backspace });
  await sleep(100);
  const left = await composerText(page);
  if (left)
    throw new Error(
      `the composer kept ${JSON.stringify(left.slice(0, 40))} after Cmd+A, Backspace`,
    );
}

/** Types `prompt` in a fresh thread and presses Enter (both through CDP). */
export async function sendPrompt(page, prompt) {
  await waitComposer(page, 30_000);
  await clearComposer(page);
  await cdpType(page, prompt.trim());
  await sleep(300);
  return cdpPress(page, "enter");
}
