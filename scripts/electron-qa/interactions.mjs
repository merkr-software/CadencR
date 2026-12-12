import assert from "node:assert/strict";
import { evaluate, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { api, events, until } from "./driver.mjs";
import { paginate } from "./interactions-history.mjs";
import { checkResponse } from "./interactions-checks.mjs";

const active = '[data-workspace-slot="active"]';
const editor = active + ' [aria-label="Message to the agent"]';
const panel = active + " .agent-prompt-gate-panel";

async function conversation(state, title) {
  const { id } = await api(state, "features", "POST", {
    project_id: state.project.id,
    title,
    worktree_mode: "skip",
  });
  return { id, title };
}

async function send(ui, prompt) {
  await ui.press(editor);
  await typeText(ui.session, prompt);
  await ui.press(active + ' [aria-label="Send message"]:enabled');
}

async function cleanComposer(ui) {
  await until(
    "empty composer without a pending decision",
    async () =>
      (await evaluate(ui.session, `document.querySelector('${editor}')?.innerText.trim()`)) ===
        "" &&
      !(await ui.visible(panel + ', [role="dialog"], ' + active + ' [aria-label="Stop agent"]')),
  );
}

function interaction(name, expected, answer) {
  return async ({ state, ui }) => {
    const feature = await conversation(state, "Interaction " + name);
    await ui.select(feature);
    const history = async () =>
      (await api(state, `features/${feature.id}/agent-state`)).sessions[0];
    const start = events(state).length;
    const prompt = "probe-" + name;
    await send(ui, prompt);
    await ui.see("begin-" + name);
    await until("open " + name, () => ui.visible(panel));
    const key = name === "questions" ? "pendingQuestions" : "pendingPermission";
    const pending = await until("saved " + key, async () => {
      const session = await history();
      return session?.[key] && session;
    });
    const trace = () => events(state).slice(start);
    assert(!trace().some((e) => e.event === "response"), "response before user action");
    await answer(ui);
    await ui.see("end-" + name);
    await cleanComposer(ui);
    const saved = await until("completed turn without a pending request", async () => {
      const session = await history();
      return (
        session.status === "completed" &&
        !session.pendingPermission &&
        !session.pendingQuestions &&
        session
      );
    });
    assert.equal(saved.sessionDbId, pending.sessionDbId);
    const reply = checkResponse(trace(), prompt, expected);
    console.log("Fixture response", name, reply.request, JSON.stringify(reply.result));
    const messages = [prompt];
    if (expected.answers) {
      messages.push("Which QA palette?\nAnswer: Indigo\n\nWhat QA caption?\nAnswer: Evening sky");
    }
    assert.deepEqual(
      saved.blocks.filter((b) => b.type === "user_message").map((b) => b.content),
      messages,
    );
    assert.equal(reply.request, pending[key].request_id);
  };
}

async function approve(ui) {
  await ui.see("echo qa-approve");
  await ui.press("text=Approve");
}

async function deny(ui) {
  await ui.see("echo qa-deny");
  await ui.press("text=Deny and continue");
  await ui.press(panel + " input");
  await pressKey(ui.session, "Enter");
}

async function questions(ui) {
  await ui.see("Which QA palette?");
  await ui.see("Indigo");
  const choice = panel + ' button[aria-keyshortcuts="2"]';
  await ui.press(choice);
  await until("Indigo selected", () => ui.visible(choice + '[aria-pressed="true"]'));
  await ui.press("text=Next");
  await ui.see("What QA caption?");
  await ui.press(panel + " input");
  await typeText(ui.session, "Evening sky");
  await ui.press("text=Submit");
}

async function history(ctx) {
  const other = await conversation(ctx.state, "Pagination neighbor");
  const feature = await conversation(ctx.state, "Paginated transcript");
  await ctx.ui.select(feature);
  await paginate(ctx, feature, other, send);
  await cleanComposer(ctx.ui);
}

export const interactionScenarios = [
  [
    "Approve one command and verify the provider decision",
    interaction("approve", { decision: "accept" }, approve),
  ],
  ["Deny a command and let the turn finish", interaction("deny", { decision: "decline" }, deny)],
  [
    "Submit a choice and a typed answer under their question IDs",
    interaction(
      "questions",
      {
        answers: { palette: { answers: ["Indigo"] }, caption: { answers: ["Evening sky"] } },
      },
      questions,
    ),
  ],
  ["Page through saved history across a quick conversation switch", history],
];
