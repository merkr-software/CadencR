import assert from "node:assert/strict";
import { clickablePoint, evaluate, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { checkArchiveResult, checkArchiveTarget, snapshotProject } from "./archive-git.mjs";
import { api, events, until } from "./driver.mjs";

const title = "Archive QA worktree";
const dialog = '[role="dialog"]';
const submit = dialog + ' button[data-variant="default"]:enabled';

async function conversations(state) {
  const projects = await api(state, "projects");
  assert.equal(projects.find(({ id }) => id === state.project.id)?.path, state.project.path);
  const lists = await Promise.all(
    projects.map(({ id }) => api(state, `features?project_id=${id}&include_archived=true`)),
  );
  return lists
    .flat()
    .map(({ id, project_id, title, status }) => ({ id, project_id, title, status }))
    .sort((a, b) => a.id - b.id);
}

async function startConversation({ state, ui }, previous) {
  const project_id = state.project.id;
  const { id } = await api(state, "features", "POST", { project_id, title, worktree_mode: "new" });
  assert(Number.isSafeInteger(id) && id > 0 && !previous.some((item) => item.id === id));
  const row = `[data-nav-type="feature"][data-nav-project-id="${project_id}"][data-nav-id="${id}"]`;
  const active = `[data-workspace-slot="active"][data-workspace-session="ws-feature-${id}"]`;
  const prompt = "probe-archive-" + id;
  await ui.press(row);
  await ui.press(active + ' [data-feature-tab-kind="agent"]');
  await ui.press(active + ' [aria-label="Message to the agent"]');
  await typeText(ui.session, prompt);
  await ui.press(active + ' [aria-label="Send message"]:enabled');
  await until("completed archive fixture turn", async () =>
    (await api(state, `features/${id}/agent-state`)).sessions.some(
      (session) => session.status === "completed",
    ),
  );
  const starts = events(state).filter(
    (event) => event.event === "start" && event.prompt === prompt,
  );
  assert.equal(starts.length, 1);
  return { id, row, active, cwd: starts[0].cwd };
}

async function verifyTarget({ state, ui }, target, before) {
  const { id, active, cwd } = target;
  assert(await ui.visible(active + " [data-feature-header]"));
  const [feature, settings] = await Promise.all([
    api(state, "features/" + id),
    api(state, `features/${id}/settings`),
  ]);
  assert.equal(feature.id, id);
  assert.equal(feature.title, title);
  assert.equal(feature.project_id, state.project.id);
  assert.equal(feature.status, "active");
  const values = Object.fromEntries(settings.map(({ key, value }) => [key, value]));
  assert.equal(values.worktree_mode, "new");
  assert.equal(values.worktree_path, cwd);
  checkArchiveTarget(before, cwd, values.worktree_branch);
  return values.worktree_branch;
}

async function chooseCleanup(ui, row) {
  const point = await until("archive row", () => clickablePoint(ui.session, row));
  await ui.session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await ui.press(row + " button:has(.lucide-archive)");
  await ui.see("Archive session?");
  async function checkChoices(checked) {
    const choices = await evaluate(
      ui.session,
      `[...document.querySelectorAll('${dialog} [role=checkbox]')].map(el =>
        [el.closest("label").innerText.split("\\n")[0], el.ariaChecked])`,
    );
    assert.deepEqual(choices, [
      ["Remove worktree", checked],
      ["Remove branch", checked],
    ]);
  }
  await checkChoices("false");
  await pressKey(ui.session, "b");
  await until("branch and worktree selected without force", async () => {
    await checkChoices("true");
    return clickablePoint(ui.session, submit);
  });
}

async function archive(ctx) {
  const { state, ui, features } = ctx;
  const before = snapshotProject(state);
  const previous = await conversations(state);
  const target = await startConversation(ctx, previous);
  const branch = await verifyTarget(ctx, target, before);
  await chooseCleanup(ui, target.row);
  await ui.press(dialog + ' button[data-variant="outline"]');
  await until("archive cancelled", async () => !(await ui.visible(dialog)));
  assert.equal(await verifyTarget(ctx, target, before), branch);

  await chooseCleanup(ui, target.row);
  assert.equal(await verifyTarget(ctx, target, before), branch);
  console.log("Archiving", target.id, branch, target.cwd);
  await ui.press(submit);
  await ui.see("Session archived");
  await ui.see("Cleanup finished: worktree, branch.");
  await until(
    "archived conversation left the active sidebar",
    async () =>
      !(await ui.visible(dialog)) &&
      !(await ui.visible(target.row)) &&
      !(await ui.visible(target.active)),
  );
  const [report, after] = await Promise.all([
    api(state, `features/${target.id}/archive-cleanup`),
    conversations(state),
  ]);
  assert.equal(report.feature_id, target.id);
  assert.equal(report.project_id, state.project.id);
  assert.equal(report.settled, true);
  assert.equal(report.cleanup.worktree.status, "done");
  assert.equal(report.cleanup.branch.status, "done");
  assert.deepEqual(
    after.filter((item) => item.id !== target.id),
    previous,
  );
  assert.deepEqual(
    after.find((item) => item.id === target.id),
    { id: target.id, project_id: state.project.id, title, status: "archived" },
  );
  checkArchiveResult(state, before, target.cwd);
  await ui.select(features.first);
  console.log(
    "Archived",
    target.id,
    "with cleanup complete and",
    previous.length,
    "other conversations preserved",
  );
}

export const archiveScenarios = [
  [
    "Cancel then archive a disposable conversation and remove only its worktree and branch",
    archive,
  ],
];
