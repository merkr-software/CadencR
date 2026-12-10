// Track A timings (TESTS.md §2): launch to typing (A1, A2), new thread to
// typing (A3), Enter to first word (A4), opening and switching to a
// 2,000-message thread (A11). The end of each time is the DOM change that shows
// the text plus the two animation frames after it, on the page clock corrected
// to the host clock; `paint: "dom"` marks a time taken without frames.
import {
  cdpType,
  clearComposer,
  launchSession,
  openNewThread,
  prepareSession,
  sendPrompt,
  waitComposer,
  waitNoActiveWork,
} from "./cadencr.mjs";
import {
  clockOffset,
  connectPage,
  installProbe,
  nowMs,
  waitForMainTarget,
  watchOnce,
} from "./cdp.mjs";
import { makeInput } from "./input.mjs";
import { log } from "./log.mjs";
import { bodyReader } from "./track-b.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const READY_MS = 60_000;

/** Host time of a probe report: second frame, else the DOM change. */
export function reportTime(report, clock) {
  const page = report.t_raf2 ?? report.t_mut;
  return { t: page + clock.offset, paint: report.t_raf2 ? "raf" : "dom" };
}

/** Focuses a visible composer when none has focus (the click a user would make); true if it did. */
async function focusIfNeeded(page) {
  return page.evaluate(`(() => {
    const sel = '[data-prompt-editor-anchor] [contenteditable="true"]';
    if (document.activeElement?.matches?.(sel)) return false;
    const el = [...document.querySelectorAll(sel)].find((node) => node.getBoundingClientRect().height > 0
      && (!node.checkVisibility || node.checkVisibility({ visibilityProperty: true })));
    if (!el) return false;
    el.focus();
    return true;
  })()`);
}

/** One launch (A1 or A2): probe typing from t0, Ready on the first probe pair in the composer. */
export async function launchToReady({ native, build, session, inputMode }) {
  const { t0, isolation } = await launchSession({ native, build, session });
  const input = makeInput({ mode: inputMode, native, pid: session.pid });
  const keys = [];
  const stop = input.probe({ intervalMs: 50, max: 1200, onKey: (key) => keys.push(key) });
  let focusClick = false;
  try {
    const target = await waitForMainTarget(session.cdpPort, READY_MS, 5);
    const page = await connectPage(target);
    session.page = page;
    await installProbe(page);
    input.setPage(page);
    const clock = await clockOffset(page, 4);
    session.clock = clock;
    const ready = watchOnce(page, { kind: "ready" }, READY_MS);
    const focuser = setInterval(() => {
      focusIfNeeded(page).then(
        (did) => (focusClick ||= did),
        (error) => log(`focus: ${error.message}`),
      );
    }, 100);
    const report = await ready.finally(() => clearInterval(focuser));
    const end = reportTime(report, clock);
    await isolation;
    return {
      s: (end.t - t0) / 1000,
      paint: end.paint,
      focus_click: focusClick,
      probes: keys.filter((k) => k.posted).length,
    };
  } finally {
    await stop();
  }
}

/** A3: from a seeded thread, the new-thread shortcut to typing accepted in the new composer. */
export async function newThreadToReady({ native, session, inputMode }) {
  const page = session.page;
  const from = await page.evaluate("location.hash");
  const markerShown = await page.evaluate("window.__cbenchVisible('unchanged')");
  if (!markerShown) return { invalid: "no seeded thread on screen before the action" };
  await page.evaluate("document.activeElement?.blur?.(), true");
  const input = makeInput({ mode: inputMode, native, pid: session.pid, page });
  const ready = watchOnce(page, { kind: "ready", notRoute: from }, 30_000);
  const t0 = await input.press("cmd+shift+n");
  const stop = input.probe({ intervalMs: 50, max: 600, onKey: () => {} });
  try {
    const report = await ready;
    const end = reportTime(report, session.clock);
    const oldStill = await page.evaluate("window.__cbenchVisible('unchanged')");
    return {
      ms: end.t - t0,
      paint: end.paint,
      invalid: oldStill ? "the old thread was still on screen after Ready" : null,
      route: report.route,
    };
  } finally {
    await stop();
  }
}

/** Untimed: empties the composer, sends `prompt` and waits for `needle` on screen. */
export async function seedTurn(page, prompt, needle, timeoutMs = 60_000) {
  await waitComposer(page, 30_000);
  await clearComposer(page);
  // Together, so a watch that fails while the prompt is being sent rejects here, not unhandled.
  await Promise.all([
    watchOnce(page, { kind: "text", needle }, timeoutMs),
    sendPrompt(page, prompt),
  ]);
  const busy = await waitNoActiveWork(page, timeoutMs);
  if (busy.length)
    throw new Error(`${busy.length} conversation(s) still working after "${prompt}"`);
}

/** A4: Enter to LEDGERMARK, split at the request's arrival in the logging proxy. */
export async function firstWord({ native, session, proxy, inputMode, dir }) {
  const page = session.page;
  await openNewThread(page, session.project.id);
  await cdpType(page, "replay:hi");
  await sleep(500);
  const input = makeInput({ mode: inputMode, native, pid: session.pid, page });
  const shown = watchOnce(page, { kind: "text", needle: "LEDGERMARK" }, 30_000);
  const t0 = await input.press("enter");
  const report = await shown;
  const end = reportTime(report, session.clock);
  // The main thread's request (task = the prompt, with tools), not the app's auto-name call that quotes it.
  // The proxy logs a request when its answer ends, after the first word is on screen.
  const isMain = (row) => row.t_request >= t0 - 5 && isMainRequest(dir, row, "replay:hi");
  const deadline = Date.now() + 60_000;
  while (!proxy.rows.some(isMain) && Date.now() < deadline) await sleep(250);
  const request = proxy.rows.find(isMain);
  if (!request) return { invalid: "no main replay:hi request in the proxy log within 60 s" };
  return {
    total: end.t - t0,
    "before-request": request.t_request - t0,
    "on-screen": end.t - request.t_request,
    paint: end.paint,
  };
}

/** The agent's own turn: its last user message ends with a text block that is the prompt, and it has tools. */
function isMainRequest(dir, row, prompt) {
  if (!/\/v1\/messages(\?|$)/.test(row.path)) return false;
  const body = bodyReader(dir)(row);
  const users = (body?.messages ?? []).filter((message) => message?.role === "user");
  const content = users.at(-1)?.content;
  const texts = Array.isArray(content)
    ? content.filter((block) => block?.type === "text").map((block) => block.text)
    : [content];
  return (body?.tools?.length ?? 0) > 0 && String(texts.at(-1) ?? "").trim() === prompt;
}

/** Clicks the sidebar row of a conversation like a user (mouse down and up at its centre). */
export async function clickThread(page, featureId) {
  const box = await page.evaluate(`(() => {
    const row = document.querySelector('[data-nav-type="feature"][data-nav-id="${featureId}"]');
    if (!row) return null;
    row.scrollIntoView({ block: "nearest" });
    const r = row.getBoundingClientRect();
    return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 };
  })()`);
  if (!box) throw new Error(`no sidebar row for conversation ${featureId}`);
  const t = nowMs();
  for (const type of ["mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
  }
  return t;
}

/** Waits for `needle` visible, then for 300 ms of DOM quiet; returns the host time of the last change. */
async function settledWith(page, clock, needle, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!(await page.evaluate(`window.__cbenchVisible(${JSON.stringify(needle)})`))) {
    if (Date.now() > deadline) return null;
    await sleep(16);
  }
  const quiet = await page.evaluate(`window.__cbenchSettled(300, ${timeoutMs})`);
  return quiet.last_activity + clock.offset;
}

/** Arms the watch for the long thread's last line drawn on screen (host time, or null). */
function longThreadShown(page, clock) {
  const shown = page
    .evaluate('window.__cbenchShownAt("LONGTHREAD-END", 30000)')
    .then((t) => (t === null ? null : t + clock.offset));
  // Awaited after the click; a run that throws first must not leave it unhandled.
  shown.catch(() => {});
  return shown;
}

/**
 * The end of an A11 time: the later of the last DOM change and the frame after
 * the long thread's last line is drawn. A thread kept mounted is shown by a
 * style change alone: without the second, the last change can be one made
 * before the click.
 */
export function longThreadEnd(lastChange, shown) {
  if (lastChange === null && shown === null) return null;
  return Math.max(lastChange ?? -Infinity, shown ?? -Infinity);
}

/** A11 open and switch: `runs` round trips short → long (open) and long → short → long (switch). */
export async function longThread({ session, shortId, longId, runs }) {
  const page = session.page;
  const open = [];
  const switches = [];
  for (let run = 0; run < runs; run += 1) {
    await clickThread(page, shortId);
    await settledWith(page, session.clock, "unchanged", 15_000);
    let shown = longThreadShown(page, session.clock);
    const t0 = await clickThread(page, longId);
    const settled = await settledWith(page, session.clock, "LONGTHREAD-END", 30_000);
    const end = longThreadEnd(settled, await shown);
    open.push(end === null ? null : Math.max(0, end - t0));
    await clickThread(page, shortId);
    await settledWith(page, session.clock, "unchanged", 15_000);
    shown = longThreadShown(page, session.clock);
    const back = await clickThread(page, longId);
    const switched = await page.evaluate("window.__cbenchSettled(300, 15000)");
    const last = longThreadEnd(switched.last_activity + session.clock.offset, await shown);
    switches.push(last - back);
  }
  return { open, switch: switches };
}

export { prepareSession };
