import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clickablePoint, evaluate, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { until } from "./driver.mjs";

const mod = process.platform === "darwin" ? 4 : 2;
const workspace = '[data-workspace-slot="active"]';
const editor = workspace + ' [data-tab-mount="editor"]';
const tabs = editor + " [data-editor-file-tab]";
const content = editor + ' .cm-content[contenteditable="true"]';
const close = (name) => `[aria-label="Close ${name}"]`;
const tab = (name) => `${tabs}:has(${close(name)})`;
const dialog = '[role="dialog"]';

// A conversation can reopen directly in Editor, with the composer hidden.
async function selectEditor(ui, feature) {
  await ui.press(`[data-nav-type="feature"][data-nav-id="${feature.id}"]`);
  const active = `${workspace}[data-workspace-session="ws-feature-${feature.id}"]`;
  await until(feature.title, () => ui.visible(active + ' [data-feature-tab-kind="editor"]'));
  // The Git badge can move the Editor button between mouse down and mouse up.
  await pressKey(ui.session, "e", mod | 8);
}

async function enterEmptyEditor(ui, feature) {
  await selectEditor(ui, feature);
  await ui.see("Open a file from the sidebar");
}

async function expectEditor(ui, names, text) {
  await until("editor tabs " + names.join(", "), async () => {
    const actual = await evaluate(
      ui.session,
      `({
      tabs: [...document.querySelectorAll('${tabs}')].map(el => el.innerText.trim()),
      documents: [...document.querySelectorAll('${content}')].filter(el => el.checkVisibility())
        .map(el => [...el.querySelectorAll(".cm-line")].map(line => line.textContent).join("\\n")),
      dialog: document.querySelector('${dialog}')?.innerText
    })`,
    );
    assert.deepEqual(actual, { tabs: names, documents: names.length ? [text] : [] });
    return true;
  });
}

async function switchTab(ui, names, name, text) {
  await ui.press(tab(name));
  await expectEditor(ui, names, text);
}

async function typeInEditor(ui, text) {
  await until("focused CodeMirror", () => ui.visible(content + ":focus"));
  await typeText(ui.session, text);
}

async function editFile(ui, names, initial, edit) {
  await pressKey(ui.session, "p", mod);
  await ui.press(`${dialog} [cmdk-item][data-value="${names.at(-1)}"]`);
  await expectEditor(ui, names, initial);
  await until("file focus", () => ui.visible(content + ":focus"));
  await pressKey(ui.session, "a", mod);
  await typeText(ui.session, edit);
  await expectEditor(ui, names, edit);
}

async function confirmClose(ui, name, choice) {
  await until("close prompt for " + name, () =>
    evaluate(
      ui.session,
      `document.querySelector('${dialog} strong')?.textContent === ${JSON.stringify(name)}`,
    ),
  );
  await ui.press("text=" + choice);
}

async function closeAll(ui, name) {
  const point = await until("tab menu for " + name, () => clickablePoint(ui.session, tab(name)));
  for (const type of ["mousePressed", "mouseReleased"]) {
    await ui.session.send("Input.dispatchMouseEvent", {
      type,
      ...point,
      button: "right",
      clickCount: 1,
    });
  }
  await ui.press("text=Close All");
}

async function discardAll(ui, names) {
  await closeAll(ui, names.at(-1));
  for (const name of names) await confirmClose(ui, name, "Discard");
  await expectEditor(ui, []);
  await ui.press(workspace + ' [data-feature-tab-kind="agent"]');
  await until("agent composer", () =>
    ui.visible(workspace + ' [aria-label="Message to the agent"]'),
  );
}

async function saveInactiveFile({ ui, features: { first, stop } }) {
  const shared = "buffer-shared.txt";
  const other = "buffer-other.txt";
  const both = [shared, other];
  assert.equal(first.cwd, stop.cwd);
  const path = join(first.cwd, shared);
  const neighbor = join(first.cwd, other);
  writeFileSync(path, "original", { flag: "wx" });
  writeFileSync(neighbor, "untouched", { flag: "wx" });

  await enterEmptyEditor(ui, first);
  await editFile(ui, [shared], "original", "first version");
  await editFile(ui, both, "untouched", "neighbor edit");
  await switchTab(ui, both, shared, "first version");
  await switchTab(ui, both, other, "neighbor edit");

  await enterEmptyEditor(ui, stop);
  await editFile(ui, [shared], "original", "second version");
  await selectEditor(ui, first);
  await expectEditor(ui, both, "neighbor edit");
  assert.equal(readFileSync(path, "utf8"), "original");
  await ui.press(tabs + " " + close(shared));
  await confirmClose(ui, shared, "Save & Close");
  await expectEditor(ui, [other], "neighbor edit");
  assert.equal(readFileSync(path, "utf8"), "first version");
  await typeInEditor(ui, "!");
  await expectEditor(ui, [other], "neighbor edit!");
  await discardAll(ui, [other]);

  await selectEditor(ui, stop);
  await expectEditor(ui, [shared], "second version");
  await discardAll(ui, [shared]);
  assert.equal(readFileSync(path, "utf8"), "first version");
  assert.equal(readFileSync(neighbor, "utf8"), "untouched");
  unlinkSync(path);
  unlinkSync(neighbor);
}

const draft = (number) => "Untitled-" + number;
const draftText = (number) => "Draft " + number;

async function createDrafts(ui, count) {
  const names = [];
  for (let i = 1; i <= count; i++) {
    names.push(draft(i));
    await pressKey(ui.session, "n", mod);
    await expectEditor(ui, names, "");
    await typeInEditor(ui, draftText(i));
    await expectEditor(ui, names, draftText(i));
  }
  return names;
}

async function cancelBatch({ ui, features }) {
  await enterEmptyEditor(ui, features.reconnect);
  const names = await createDrafts(ui, 2);
  await switchTab(ui, names, draft(1), draftText(1));
  await closeAll(ui, draft(1));
  await confirmClose(ui, draft(1), "Discard");
  await confirmClose(ui, draft(2), "Cancel");
  await expectEditor(ui, names, draftText(1));
  await switchTab(ui, names, draft(2), draftText(2));
  await switchTab(ui, names, draft(1), draftText(1));
  await discardAll(ui, names);
}

async function softLimit({ ui, features }) {
  await enterEmptyEditor(ui, features.parallel);
  const names = await createDrafts(ui, 11);
  for (let i = 1; i <= names.length; i++) {
    await switchTab(ui, names, draft(i), draftText(i));
  }
  await discardAll(ui, names);
}

export const bufferScenarios = [
  [
    "Save and close an inactive tab without mixing edits to the same file across conversations",
    saveInactiveFile,
  ],
  ["Keep both drafts after discarding one and cancelling Close All", cancelBatch],
  ["Keep modified drafts beyond the ten-tab soft limit", softLimit],
];
