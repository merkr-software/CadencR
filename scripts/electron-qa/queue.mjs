import assert from "node:assert/strict";
import { checkDeliveries, checkDistinct, checkReplay, hold } from "./queue-checks.mjs";
import { evaluate, openSession, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { api, events, gate, until } from "./driver.mjs";

const active = '[data-workspace-slot="active"]';
const editor = active + ' [aria-label="Message to the agent"]';
const rail = active + " [data-composer-queue]";
const modifier = process.platform === "darwin" ? 4 : 2;

async function draft(ui, text) {
  await until(
    "composer draft " + JSON.stringify(text),
    async () =>
      (await evaluate(ui.session, `document.querySelector('${editor}')?.innerText.trim()`)) ===
      text,
  );
}

// Pause only this conversation's queue responses. Chromium must receive a real
// 200 before we can lose it. Never fabricate a response or resend via the API.
async function intercept(state, path) {
  const paused = [];
  const failures = [];
  const session = await openSession(state.ports.cdp, state.urls.renderer, ({ method, params }) => {
    if (method !== "Fetch.requestPaused") return;
    if (params.request.method === "POST") paused.push(params);
    else
      session
        .send("Fetch.continueRequest", { requestId: params.requestId })
        .catch((error) => failures.push(error));
  });
  const url = state.urls.service + "/api/" + path;
  try {
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: url, requestStage: "Response" }],
    });
  } catch (error) {
    session.close();
    throw error;
  }
  async function response(send, lose) {
    assert.equal(paused.length, 0, "queue POST before the UI action");
    await send();
    const { requestId, request, responseStatusCode } = await until("queue POST response", () =>
      paused.shift(),
    );
    assert.equal(request.url, url);
    assert.equal(responseStatusCode, 200);
    const { body, base64Encoded } = await session.send("Fetch.getResponseBody", { requestId });
    const row = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString() : body);
    const { content, message_uuid: uuid } = JSON.parse(request.postData);
    if (lose)
      await session.send("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" });
    else await session.send("Fetch.continueRequest", { requestId });
    console.log(
      "Queue POST",
      responseStatusCode,
      uuid,
      row.id,
      row.status,
      lose ? "reset" : "received",
    );
    return { content, uuid, row };
  }
  return {
    response,
    async close() {
      try {
        await session.send("Fetch.disable");
      } finally {
        session.close();
      }
      if (failures.length) throw new AggregateError(failures, "Could not continue queue reads");
      assert.equal(paused.length, 0, "unexpected extra queue POST");
    },
  };
}

async function start({ state, ui }, name) {
  const title = "Queue " + name;
  const { id } = await api(state, "features", "POST", {
    project_id: state.project.id,
    title,
    worktree_mode: "skip",
  });
  const feature = { id, title, cwd: state.paths.project };
  await ui.select(feature);
  const history = async () => (await api(state, `features/${id}/agent-state`)).sessions[0];
  const { sessionDbId } = await until(title + " session", history);
  const path = `sessions/${sessionDbId}/prompt-queue`;
  const baseline = events(state).length;
  const release = gate(state, feature, hold);
  await ui.send(hold);
  const traffic = await intercept(state, path);
  const content = "probe-queue-" + name;

  async function savedDraft(expected) {
    await until(title + " saved draft " + JSON.stringify(expected), async () => {
      const settings = await api(state, `features/${id}/settings`);
      return (settings.find(({ key }) => key === "draft_prompt")?.value ?? "") === expected;
    });
  }

  async function submit({ type = false, lose = false, click = false } = {}) {
    await ui.press(editor);
    if (type) await typeText(ui.session, content);
    await draft(ui, content);
    const post = await traffic.response(
      () =>
        click
          ? ui.press(active + ' [aria-label="Send message"]:enabled')
          : pressKey(ui.session, "Enter", modifier),
      lose,
    );
    assert.equal(post.content, content);
    assert.match(post.uuid, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
    assert.equal(post.row.session_id, sessionDbId);
    assert(Number.isSafeInteger(post.row.id));
    if (lose) await ui.see("Queue request unconfirmed");
    await draft(ui, lose ? content : "");
    if (lose) await savedDraft(content);
    return post;
  }

  const deliveries = () =>
    events(state)
      .slice(baseline)
      .filter((e) => e.event === "start" && e.prompt.startsWith("probe-queue-"))
      .map((e) => e.prompt);

  async function pending(...posts) {
    const rows = posts.map((p) => p.row);
    for (const row of rows) {
      assert.equal(row.status, "pending");
      assert.equal(row.content, content);
    }
    assert.deepEqual(await api(state, path), rows);
    await until("visible queue rows " + rows.length, async () => {
      const shown = await evaluate(
        ui.session,
        `Array.from(document.querySelectorAll('${rail} li span[title]'), el => el.title)`,
      );
      return shown.length === rows.length && shown.every((text) => text === content);
    });
    assert.deepEqual(deliveries(), ["probe-" + hold]);
  }

  async function completed(posts, expectedDraft = "") {
    await Promise.all([draft(ui, expectedDraft), savedDraft(expectedDraft)]);
    const saved = await until(title + " completed", async () => {
      if (await ui.visible(rail + ", " + active + ' [aria-label="Stop agent"]')) return false;
      const session = await history();
      return session.status === "completed" && session;
    });
    assert.equal(saved.sessionDbId, sessionDbId);
    assert.deepEqual(await api(state, path), []);
    const starts = deliveries();
    checkDeliveries(posts, saved.blocks, starts);
    console.log(title, "fixture starts", starts, "queue empty");
  }

  return { ui, submit, pending, release, completed, close: traffic.close };
}

function scenario(name, exercise) {
  return async (ctx) => {
    const queue = await start(ctx, name);
    try {
      await exercise(queue);
      assert(!(await ctx.ui.visible('[role="dialog"]')));
    } finally {
      await queue.close();
    }
  };
}

async function retry({ submit, pending, release, completed }) {
  const first = await submit({ type: true, lose: true });
  await pending(first);
  checkReplay(first, await submit(), "pending");
  await pending(first);
  await release();
  await completed([first]);
}

async function repeat({ submit, pending, release, completed }) {
  const first = await submit({ type: true });
  await pending(first);
  const second = await submit({ type: true });
  checkDistinct(first, second);
  await pending(first, second);
  await release();
  await completed([first, second]);
}

async function late({ submit, pending, release, completed }) {
  const first = await submit({ type: true, lose: true });
  await pending(first);
  await release();
  await completed([first], first.content);
  checkReplay(first, await submit({ click: true }), "delivered");
  await completed([first]);
}

async function cancel({ ui, submit, pending, release, completed }) {
  const first = await submit({ type: true, lose: true });
  await pending(first);
  const edited = first.content + "-edited";
  await ui.press(rail + ' button[aria-label="Edit"]');
  await ui.press(rail + ' textarea[aria-label="Edit queued message"]');
  await pressKey(ui.session, "ArrowDown");
  await typeText(ui.session, "-edited");
  await pressKey(ui.session, "Enter");
  await until("saved queue edit", () => ui.visible(rail + ` [title="${edited}"]`));
  await ui.press(rail + ' button[aria-label="Remove"]');
  await until("removed queue row", async () => !(await ui.visible(rail)));
  const replay = await submit();
  checkReplay(first, replay, "cancelled", edited);
  await pending();
  await release();
  await completed([]);
}

export const queueScenarios = [
  ["Retry a lost queue response once during a live turn", scenario("retry", retry)],
  ["Deliver two intentional identical messages in order", scenario("repeat", repeat)],
  ["Retry an already delivered draft with Send", scenario("late", late)],
  [
    "Edit and remove a queued message before retrying its lost response",
    scenario("cancel", cancel),
  ],
];
