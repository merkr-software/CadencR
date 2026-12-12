import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate, pressKey } from "../isolated-qa/cdp.mjs";
import { dialog, modifier, until, workspace } from "./driver.mjs";
import {
  closeButton,
  content,
  editFile,
  enterEmptyEditor,
  focusedEditor,
  replaceText,
  returnToAgent,
} from "./editor.mjs";
import { checkPreserved, duringWrite } from "./conflicts-write.mjs";

const indicator = workspace + ' button[title^="File changed on disk"]';

async function save(ui, file) {
  await focusedEditor(ui, file.name);
  await pressKey(ui.session, "s", modifier);
}

function buffer(ui) {
  return evaluate(ui.session, `document.querySelector('${content}')?.innerText`);
}

function createFile({ features }, id) {
  const feature = features.parallel;
  const name = `qa-${id}.txt`;
  const path = join(feature.cwd, name);
  const original = "original-" + id;
  const draft = "local-" + id;
  writeFileSync(path, original, { flag: "wx", mode: 0o600 });
  return { feature, name, path, original, draft };
}

async function openDraft(ui, { feature, name, path, original, draft }) {
  await enterEmptyEditor(ui, feature);
  await editFile(ui, [name], original, draft);
  assert.equal(readFileSync(path, "utf8"), original);
}

async function preserved(ui, file, disk) {
  assert(await ui.visible(closeButton(file.name)), "file tab disappeared");
  checkPreserved(file, await buffer(ui), disk);
}

async function requestClose(ui, file) {
  await ui.press(closeButton(file.name));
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
  await ui.press(content);
  if (expected !== file.draft) {
    await replaceText(ui, expected);
    await until("typed " + expected, async () => (await buffer(ui)) === expected);
  }
  await save(ui, file);
  await until(
    "saved " + file.name,
    async () =>
      readFileSync(file.path, "utf8") === expected && !(await ui.body()).includes("Saving…"),
  );
  assert.equal(await buffer(ui), expected);
  await ui.press(closeButton(file.name));
  await until("closed " + file.name, async () => !(await ui.visible(closeButton(file.name))));
  assert(!(await ui.visible(dialog)), "unexpected close confirmation");
  await returnToAgent(ui);
  assert.equal(readFileSync(file.path, "utf8"), expected);
  unlinkSync(file.path);
}

async function openConflict(ui, file, first) {
  await openDraft(ui, file);
  writeFileSync(file.path, first);
  await save(ui, file);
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
}

async function changed(ctx) {
  const { ui, state } = ctx;
  const file = createFile(ctx, "conflict");
  const first = "external-one";
  const second = "external-two";
  await duringWrite(state, file, {
    prepare: () => openConflict(ui, file, first),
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
  const file = createFile(ctx, "deletion");
  await duringWrite(state, file, {
    prepare: () => openDraft(ui, file),
    trigger: () => save(ui, file),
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
  const file = createFile(ctx, "read-only");
  try {
    await duringWrite(state, file, {
      prepare: () => openDraft(ui, file),
      trigger: () => save(ui, file),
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
