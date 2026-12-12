import assert from "node:assert/strict";
import { evaluate, openSession } from "../isolated-qa/cdp.mjs";
import { api, events, until } from "./driver.mjs";
import { checkBoundary } from "./interactions-checks.mjs";

const scroller = '[data-workspace-slot="active"] [data-testid="agent-stream-scroller"]';
const turns = Array.from({ length: 16 }, (_, i) => "history-" + String(i + 1).padStart(2, "0"));
const prompts = turns.map((t) => "probe-" + t);
const markers = turns.flatMap((t) => ["probe-" + t, "answer-" + t]);

async function scrollUntil(ui, label, read) {
  return until(label, async () => {
    const found = await read();
    if (found) return found;
    const point = await evaluate(
      ui.session,
      `(() => {
      const el = document.querySelector('${scroller}');
      if (!el || el.scrollHeight <= el.clientHeight) return null;
      const box = el.getBoundingClientRect();
      const x = box.x + box.width/2, y = box.y + box.height/2;
      if (!el.contains(document.elementFromPoint(x,y))) return null;
      return { x, y, deltaY: -el.clientHeight };
    })()`,
    );
    if (point) {
      await ui.session.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: point.x,
        y: point.y,
      });
      await ui.session.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        deltaX: 0,
        ...point,
      });
    }
    return false;
  });
}

async function visible(ui) {
  return evaluate(
    ui.session,
    `document.querySelector('${scroller}')?.innerText.match(/(?:probe|answer)-history-[0-9]{2}/g) ?? []`,
  );
}

export async function paginate({ state, ui }, feature, other, send) {
  const path = "features/" + feature.id + "/agent-state";
  const start = events(state).length;
  let saved;
  for (const [i, prompt] of prompts.entries()) {
    await send(ui, prompt);
    const answer = "answer-" + turns[i];
    await ui.see(answer);
    saved = await until("completed and saved " + prompt, async () => {
      if (await ui.visible('[data-workspace-slot="active"] [aria-label="Stop agent"]')) return;
      const [session] = (await api(state, path)).sessions;
      return (
        session.status === "completed" &&
        session.blocks.some((b) => b.type === "text" && b.content === answer) &&
        session
      );
    });
  }
  assert.deepEqual(
    saved.blocks.filter((b) => ["user_message", "text"].includes(b.type)).map((b) => b.content),
    markers,
  );
  assert.deepEqual(
    events(state)
      .slice(start)
      .filter((e) => e.event === "start" && e.prompt.startsWith("probe-history-"))
      .map((e) => e.prompt),
    prompts,
  );
  await ui.select(other);
  const prior = await evaluate(ui.session, "performance.timeOrigin");
  await ui.session.send("Page.reload");
  await until(
    "fresh renderer",
    async () =>
      (await evaluate(ui.session, "performance.timeOrigin")) !== prior &&
      (await ui.visible('[data-nav-type="project"]')),
  );
  await ui.select(feature);
  await ui.see(markers.at(-1));
  let paused;
  const session = await openSession(state.ports.cdp, state.urls.renderer, ({ method, params }) => {
    if (method === "Fetch.requestPaused") paused = params;
  });
  try {
    await session.send("Fetch.enable", {
      patterns: [
        { urlPattern: state.urls.service + "/api/" + path + "*before=*", requestStage: "Response" },
        { urlPattern: state.urls.service + "/api/" + path + "*until=*", requestStage: "Response" },
      ],
    });
    const page = await scrollUntil(ui, "older history request", () => paused);
    assert.equal(page.request.method, "GET");
    assert.equal(page.responseStatusCode, 200);
    const { requestId } = page;
    const { body, base64Encoded } = await session.send("Fetch.getResponseBody", { requestId });
    const [older] = JSON.parse(
      base64Encoded ? Buffer.from(body, "base64").toString() : body,
    ).sessions;
    assert.equal(older.sessionDbId, saved.sessionDbId);
    const previous = older.blocks
      .filter((b) => ["user_message", "text"].includes(b.type))
      .map((b) => b.content);
    console.log("Older page", page.responseStatusCode, page.request.url, previous);
    await ui.select(other);
    assert(!(await ui.body()).includes("probe-history-"));
    await session.send("Fetch.continueRequest", { requestId });
    await session.send("Fetch.disable");
    await ui.select(feature);
    const shown = await scrollUntil(ui, "older turns rendered", async () => {
      const window = await visible(ui);
      return window.includes(previous.at(-2)) && window;
    });
    console.log("Transcript at top", shown);
    checkBoundary(markers, previous, shown);
  } finally {
    session.close();
  }
}
