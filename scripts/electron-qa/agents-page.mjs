import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { evaluate, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { conversation, modifier, stopButton, until } from "./driver.mjs";

const answers = ["91", "92", "93", "94"].map((turn) => "history-" + turn);
const longDraft = "A draft tall enough to meet the cap of the composer. ".repeat(40);

/** The transcript's rows, the draft's width and the composer's card in its pane. */
function look(ui, pane) {
  return evaluate(
    ui.session,
    `(() => {
      const pane = document.querySelector('${pane}');
      const box = (element) => {
        const { left, top, width, bottom } = element.getBoundingClientRect();
        return [left, top, width, bottom].map((edge) => Math.round(edge * 10) / 10);
      };
      const card = pane.querySelector("[data-composer-card]");
      const instruments = card.querySelector('[data-composer-instruments="bottom"]');
      const [, top, , bottom] = box(card);
      const title = box(pane.querySelector("[data-pane-tab-strip]"))[3];
      const transcript = pane.querySelector("[data-stream-dissolve]");
      const covered = parseFloat(getComputedStyle(transcript).marginBottom);
      return {
        window: [innerWidth, innerHeight],
        open: getComputedStyle(instruments).visibility === "visible",
        instrumentRows: card.dataset.instrumentRows,
        title,
        top,
        height: Math.round(bottom - top),
        // Where the transcript is cut, and the end of its last line: "Working", or
        // the one that closes the turn.
        clip: box(transcript)[3] + covered,
        end: box(pane.querySelector("[data-stream-end-gap]"))[1],
        clear: [top - title, box(pane)[3] - bottom],
        draftWidth: box(card.querySelector("[contenteditable]"))[2],
        rows: [...pane.querySelectorAll("[data-row-key]")].map((element) => [
          element.dataset.rowKey,
          ...box(element),
        ]),
      };
    })()`,
  );
}

/** The pane once `ready`, and still: a window that was just resized lays out in steps. */
function settled(ui, pane, label, ready) {
  let last;
  return until(label, async () => {
    const seen = await look(ui, pane);
    const still = isDeepStrictEqual(seen, last);
    last = seen;
    return still && ready(seen) && seen;
  });
}

async function take(ui, pane) {
  await ui.press(pane + " [contenteditable]");
  return settled(ui, pane, "open composer", ({ open }) => open);
}

function assertLastLineShows({ end, clip }, label) {
  assert(end <= clip, `${label}: the composer covers the last line by ${end - clip} px`);
}

async function leave(ui, pane) {
  await ui.press(pane + " [data-agent-pane-title]");
  return settled(ui, pane, "composer at rest", ({ open }) => !open);
}

/** Take the pane to write in it, then leave it: nothing the user reads moves. */
async function takeAndLeave(ui, pane, label, { instrumentRows, squeezed = false }) {
  const before = await look(ui, pane);
  const open = await take(ui, pane);
  const after = await leave(ui, pane);

  assert.equal(open.instrumentRows, instrumentRows, label + ": instrument rows");
  assert(open.height > before.height, label + ": the composer did not open");
  assert.equal(open.draftWidth, before.draftWidth, label + ": the draft wraps anew");
  for (const { clear } of [before, open]) {
    assert(Math.min(...clear) >= 0, label + ": the composer leaves its pane by " + clear);
  }
  assert.deepEqual(after, before, label + ": leaving the pane changed it");
  // What the open composer covers may move: nobody sees it.
  const read = open.rows.filter(([, , , , end]) => end > open.title && end <= open.top);
  assert.equal(read.length === 0, squeezed, label + ": rows left to read");
  if (!squeezed) assertLastLineShows(open, label);
  for (const row of read) {
    assert.deepEqual(
      row,
      before.rows.find(([key]) => key === row[0]),
      label + ": the text moved",
    );
  }
  console.log(label, before.height, "to", open.height, "px,", read.length, "rows still");
}

/** What moves as the composer opens and folds still gets the click it is pressed for. */
async function pressMovingControls(ui, pane) {
  const card = pane + " [data-composer-card]";
  const queue = pane + " [data-composer-queue]";
  const stop = pane + ' [aria-label="Stop agent"]';
  const editor = `document.querySelector('${card} [contenteditable]')`;
  const drafted = (text) =>
    until(`draft "${text}"`, async () => {
      return (await evaluate(ui.session, editor + ".innerText.trim()")) === text;
    });
  async function pressStop() {
    await ui.press(stop);
    await until("stopped agent", async () => !(await ui.visible(stop)));
  }

  await take(ui, pane);
  await pressKey(ui.session, "a", modifier);
  await pressKey(ui.session, "Backspace");
  await drafted("");
  await typeText(ui.session, "Queued from its pane");
  await drafted("Queued from its pane");
  await pressKey(ui.session, "Enter", modifier);
  await ui.press(queue + ' [aria-label="Remove"]');
  await until("message off the queue", async () => !(await ui.visible(queue)));

  const { rows } = await settled(ui, pane, "open composer", ({ open }) => open);
  await ui.press(pane + ' [data-testid="message-navigator-tick"]');
  await settled(ui, pane, "first prompt in view", (seen) => {
    return seen.open && !isDeepStrictEqual(seen.rows, rows);
  });

  // An open menu holds the focus, and closes under the press.
  const history = card + ' [aria-label="Prompt history and stashed drafts"]';
  await ui.press(history);
  await until("prompt history", () => ui.visible(history + '[aria-expanded="true"]'));
  await pressStop();

  await take(ui, pane);
  await typeText(ui.session, "probe-stop");
  await drafted("probe-stop");
  await pressKey(ui.session, "Enter");
  await until("working agent", () => ui.visible(stop));
  await until("Working line", async () => {
    const transcript = `document.querySelector('${pane} [data-transcript-scroller]')`;
    return /^\W*Working/m.test(await evaluate(ui.session, transcript + ".innerText"));
  });
  assertLastLineShows(await settled(ui, pane, "working pane", ({ open }) => open), "Working");
  await leave(ui, pane);
  await pressStop();
  await settled(ui, pane, "composer at rest after Stop", ({ open }) => !open);
}

async function stillText({ state, ui }) {
  const feature = await conversation(state, "Agents page");
  await ui.select(feature);
  for (const answer of answers) {
    await ui.submit("probe-" + answer);
    await ui.see("answer-" + answer);
    await until("finished " + answer, async () => !(await ui.visible(stopButton)));
  }
  await ui.send("stop");
  await ui.press('[data-nav-type="agents"]');

  const pane = `[data-agent-pane="${feature.id}"]`;
  await ui.press(pane + " [data-agent-pane-title]");
  // Alone in view: its width, hence its instrument rows, is the window's.
  await ui.press(pane + ' [aria-label="Enlarge"]');
  async function resize(width, height) {
    await ui.session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await settled(ui, pane, `window of ${width}×${height}`, ({ window, open }) => {
      return !open && isDeepStrictEqual(window, [width, height]);
    });
  }
  try {
    await resize(1200, 800);
    await takeAndLeave(ui, pane, "Wide pane", { instrumentRows: "1" });
    await resize(800, 800);
    await takeAndLeave(ui, pane, "Narrow pane", { instrumentRows: "2" });

    await take(ui, pane);
    await typeText(ui.session, longDraft);
    await leave(ui, pane);
    await takeAndLeave(ui, pane, "Long draft", { instrumentRows: "2" });
    await resize(800, 360);
    await takeAndLeave(ui, pane, "Short pane", { instrumentRows: "2", squeezed: true });
    await resize(800, 800);

    await pressMovingControls(ui, pane);
    // Its row in the sidebar's inbox moves the others down: let it come first.
    await ui.see("Review");
  } finally {
    await ui.session.send("Emulation.clearDeviceMetricsOverride");
  }
  await ui.select(feature, `[data-feature-depth][data-nav-id="${feature.id}"]`);
}

/** The grids by their tab: the one shown is starred, each with how many agents it holds. */
function grids(ui) {
  return evaluate(
    ui.session,
    `[...document.querySelectorAll("[data-grid-tab]")].map((tab) => {
      const [name, count] = tab.innerText.split("\\n");
      return (tab.dataset.state === "on" ? "*" : "") + name + " " + count;
    })`,
  );
}

/** Pick an agent for a grid of its own: refreshing takes it off the others only. */
async function composeGrid({ state, ui }) {
  const feature = await conversation(state, "Picked by hand");
  const pane = `[data-agent-pane="${feature.id}"]`;
  const shows = (label, ...expected) =>
    until(label, async () => isDeepStrictEqual(await grids(ui), expected));
  const refresh = () => pressKey(ui.session, "r", modifier);

  await ui.press('[data-nav-type="agents"]');
  await until("grids", async () => (await grids(ui)).length === 1);
  await ui.press('[data-agents-header] [aria-label="New grid"]');
  const rows = '[data-agents-composer] [role="row"]';
  await ui.press(`${rows}[title^="${feature.title}"]`);
  await until("agent on the plan", () => ui.visible("[data-composer-plan] .agents-plan-card"));
  await ui.press('[data-agents-header] [aria-label="Done"]');

  await ui.press(pane + " [contenteditable]");
  await typeText(ui.session, "probe-history-95");
  // The composer opened under the pointer: its buttons wait for it to move.
  await pressKey(ui.session, "Enter");
  await ui.see("answer-history-95");
  const stop = pane + ' [aria-label="Stop agent"]';
  await until("finished turn", async () => !(await ui.visible(stop)));
  const [active] = await grids(ui);
  await shows("named grid", active, "*Picked by hand 1");
  // A click in its pane reads the reply.
  await ui.press(pane + " [data-agent-pane-title]");
  await refresh();
  await ui.see("The grid is up to date.");
  await shows("picked agent still there", active, "*Picked by hand 1");

  await ui.press('[data-grid-tab="0"]');
  await until("agent in both grids", () => ui.visible(pane));
  await refresh();
  await until("finished agent tidied up", async () => !(await ui.visible(pane)));

  await ui.press("[data-grid-tab]:last-of-type");
  await until("picked agent", () => ui.visible(pane));
  await ui.press('[data-agents-header] [aria-label="Compose"]');
  await ui.press('[data-agents-composer] [aria-label="Delete this grid"]');
  await until("grid deleted", async () => (await grids(ui)).length === 1);
  await ui.select(feature);
}

export const agentsPageScenarios = [
  ["Take and leave a pane of the Agents page: its text stays, its buttons answer", stillText],
  ["Pick an agent for a grid, refresh both grids and delete the new one", composeGrid],
];
