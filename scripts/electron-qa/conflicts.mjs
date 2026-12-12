import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { until } from "./driver.mjs";
import { checkPreserved, duringWrite } from "./conflicts-write.mjs";

const modifier = process.platform === "darwin" ? 4 : 2;
const editor = '[data-workspace-slot="active"] .cm-content[contenteditable="true"]:not([hidden] *)';
const indicator = '[data-workspace-slot="active"] button[title^="File changed on disk"]';
const dialog = '[role="dialog"]';
const save = (ui) => pressKey(ui.session, "s", modifier);
const closeButton = (file) =>
  `[data-workspace-slot="active"] [data-editor-file-tab] [aria-label="Close ${file.name}"]`;

function buffer(ui) {
  return evaluate(ui.session, `document.querySelector('${editor}')?.innerText`);
}

async function edit(ui, value) {
  await ui.press(editor);
  await pressKey(ui.session, "a", modifier);
  await typeText(ui.session, value);
  await until("typed " + value, async () => (await buffer(ui)) === value);
}

async function openDraft({ ui, features }, id) {
  const feature = features.parallel;
  const name = `qa-${id}.txt`;
  const path = join(feature.cwd, name);
  const original = "original-" + id;
  const draft = "local-" + id;
  writeFileSync(path, original, { flag: "wx", mode: 0o600 });
  await ui.select(feature);
  await ui.press("text=Editor");
  await ui.press("text=Search files…");
  await until("file search", () => ui.visible('[role="dialog"] input:focus'));
  await typeText(ui.session, name);
  await ui.press(`[role="dialog"] [cmdk-item][data-value="${name}"]`);
  await until("loaded " + name, async () => (await buffer(ui)) === original);
  await edit(ui, draft);
  assert.equal(readFileSync(path, "utf8"), original);
  return { feature, name, path, original, draft };
}

async function preserved(ui, file, disk) {
  assert(await ui.visible(closeButton(file)), "file tab disappeared");
  checkPreserved(file, await buffer(ui), disk);
}

async function requestClose(ui, file) {
  await ui.press(closeButton(file));
  await ui.see("You have unsaved changes in " + file.name);
}

async function dismiss(ui, action) {
  await ui.press("text=" + action);
  await until("dialog closed", async () => !(await ui.visible(dialog)));
}

async function resolveChange(ui, file, action, expected) {
  await ui.press("text=" + action);
  await ui.see("Disk change resolved.");
  await dismiss(ui, "Keep editing");
  assert(!(await ui.visible(indicator)));
  assert.equal(await buffer(ui), expected);
  assert.equal(readFileSync(file.path, "utf8"), expected);
}

async function saveAndFinish(ui, file, expected = file.draft) {
  if (expected === file.draft) await ui.press(editor);
  else await edit(ui, expected);
  await save(ui);
  await until(
    "saved " + file.name,
    async () =>
      readFileSync(file.path, "utf8") === expected && !(await ui.body()).includes("Saving…"),
  );
  assert.equal(await buffer(ui), expected);
  await ui.press(closeButton(file));
  await until("closed " + file.name, async () => !(await ui.visible(closeButton(file))));
  assert(!(await ui.visible(dialog)), "unexpected close confirmation");
  await ui.press("text=Agent");
  await until("agent composer", () =>
    ui.visible('[data-workspace-slot="active"] [aria-label="Message to the agent"]'),
  );
  assert.equal(readFileSync(file.path, "utf8"), expected);
  unlinkSync(file.path);
}

async function changed(ctx) {
  const { ui, state } = ctx;
  const file = await openDraft(ctx, "conflict");
  const first = "external-one";
  const second = "external-two";
  writeFileSync(file.path, first);
  await save(ui);
  await ui.see("File changed on disk.");
  await until("disk conflict", () => ui.visible(indicator));
  await preserved(ui, file, first);

  // The watcher may already have rejected the shortcut locally. Require a
  // fresh warning from Save & Close even if the previous message was identical.
  const warning = "Use the orange disk indicator";
  await until("previous warning cleared", async () => !(await ui.body()).includes(warning));
  await requestClose(ui, file);
  await ui.press("text=Save & Close");
  await ui.see(warning);
  assert(await ui.visible(dialog), "Save & Close dismissed the conflict");
  await preserved(ui, file, first);
  await dismiss(ui, "Cancel");

  await ui.press(indicator);
  await duringWrite(state, file, {
    baseline: first,
    trigger: () => ui.press("text=Overwrite disk"),
    changeDisk: () => writeFileSync(file.path, second),
    status: 409,
  });
  await until("overwrite conflict in dialog", () =>
    evaluate(
      ui.session,
      `document.querySelector('[role="dialog"] [role="alert"]')?.innerText.includes("Reload or explicitly overwrite the disk version.")`,
    ),
  );
  await preserved(ui, file, second);
  await resolveChange(ui, file, "Discard edits and reload", second);
  await saveAndFinish(ui, file, "saved-after-reload");
}

async function deleted(ctx) {
  const { ui, state } = ctx;
  const file = await openDraft(ctx, "deletion");
  await duringWrite(state, file, {
    trigger: () => save(ui),
    changeDisk: () => unlinkSync(file.path),
    status: 409,
  });
  await ui.see("File was deleted on disk.");
  await ui.press(indicator);
  await ui.see("Overwrite disk");
  await preserved(ui, file, null);
  await resolveChange(ui, file, "Overwrite disk", file.draft);
  await saveAndFinish(ui, file, "saved-after-recreation");
}

async function denied(ctx) {
  const { ui, state } = ctx;
  const file = await openDraft(ctx, "read-only");
  try {
    await duringWrite(state, file, {
      trigger: () => save(ui),
      changeDisk: () => chmodSync(file.path, 0o444),
      status: 400,
    });
    await ui.see("Permission denied while saving file");
    assert(!(await ui.visible(indicator)), "write error reported as a conflict");
    await preserved(ui, file, file.original);
    await requestClose(ui, file);
    await dismiss(ui, "Cancel");
    await preserved(ui, file, file.original);
    assert.equal(statSync(file.path).mode & 0o777, 0o444);
  } finally {
    chmodSync(file.path, 0o600);
  }
  await saveAndFinish(ui, file);
}

export const conflictScenarios = [
  ["Block closing a conflict, reject a stale overwrite, reload and save again", changed],
  ["Keep local edits after external deletion and recreate only on confirmation", deleted],
  ["Keep a read-only file and its draft intact, then retry after restoring permissions", denied],
];
