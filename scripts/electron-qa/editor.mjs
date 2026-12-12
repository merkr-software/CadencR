import assert from "node:assert/strict";
import { evaluate, pressKey, typeText } from "../isolated-qa/cdp.mjs";
import { composer, dialog, modifier, until, workspace } from "./driver.mjs";

const editor = workspace + ' [data-tab-mount="editor"]';
const tabs = editor + " [data-editor-file-tab]";
export const content = editor + ' .cm-content[contenteditable="true"]:not([hidden] *)';
const close = (name) => `[aria-label="Close ${name}"]`;
export const tab = (name) => `${tabs}:has(${close(name)})`;
export const closeButton = (name) => tabs + " " + close(name);

// A conversation can reopen directly in Editor, with the composer hidden.
export async function selectEditor(ui, feature) {
  const active = await ui.selectWorkspace(feature);
  await until(feature.title, () => ui.visible(active + ' [data-feature-tab-kind="editor"]'));
  // The Git badge can move the Editor button between mouse down and mouse up.
  await pressKey(ui.session, "e", modifier | 8);
}

export async function enterEmptyEditor(ui, feature) {
  await selectEditor(ui, feature);
  await ui.see("Open a file from the sidebar");
}

export async function expectEditor(ui, names, text) {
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

export async function typeInEditor(ui, text) {
  await until("focused CodeMirror", () => ui.visible(content + ":focus"));
  await typeText(ui.session, text);
}

export async function editFile(ui, names, initial, edit) {
  await pressKey(ui.session, "p", modifier);
  await until("file search", () => ui.visible(dialog + " input:focus"));
  const name = names.at(-1);
  await typeText(ui.session, name);
  await ui.press(`${dialog} [cmdk-item][data-value="${name}"]`);
  await expectEditor(ui, names, initial);
  await replaceText(ui, edit);
  await expectEditor(ui, names, edit);
}

export async function replaceText(ui, value) {
  await until("file focus", () => ui.visible(content + ":focus"));
  await pressKey(ui.session, "a", modifier);
  await typeText(ui.session, value);
}

export async function returnToAgent(ui) {
  await expectEditor(ui, []);
  await ui.press(workspace + ' [data-feature-tab-kind="agent"]');
  await until("agent composer", () => ui.visible(composer));
}
