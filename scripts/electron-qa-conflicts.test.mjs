import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkPreserved, checkWrite, isEditorRead } from "./electron-qa/conflicts-write.mjs";

test("only the target conversation's file read proves interception is active", () => {
  const service = "http://127.0.0.1:5000";
  const file = { feature: { id: 8 }, name: "qa-deletion.txt" };
  const url = service + "/api/editor/read?project_id=2&feature_id=8&file_path=qa-deletion.txt";
  assert(isEditorRead({ method: "GET", url }, service, file));
  for (const other of [
    url.replace("5000", "5001"),
    url.replace("read", "write"),
    url.replace("id=8", "id=80"),
    url.replace("deletion", "read-only"),
  ])
    assert(!isEditorRead({ method: "GET", url: other }, service, file));
  assert(!isEditorRead({ method: "OPTIONS", url }, service, file));
});

test("the paused save must carry this draft and the exact revision the user saw", () => {
  const file = { feature: { id: 8 }, name: "sample.txt", draft: "mine" };
  const request = {
    feature_id: 8,
    file_path: "sample.txt",
    content: "mine",
    expected_revision: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  checkWrite(request, file, "abc");
  for (const change of [
    { feature_id: 9 },
    { file_path: "other.txt" },
    { content: "theirs" },
    { expected_revision: undefined },
    { expected_revision: "missing" },
  ]) {
    assert.throws(() => checkWrite({ ...request, ...change }, file, "abc"), assert.AssertionError);
  }
  assert.throws(() => checkWrite(request, file, "abc\n"), assert.AssertionError);
});

test("reject a lost draft, a recreated file or a silent overwrite independently", (t) => {
  const root = mkdtempSync(join(tmpdir(), "editor conflict "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = { path: join(root, "sample.txt"), draft: "mine" };
  checkPreserved(file, "mine", null);
  writeFileSync(file.path, "theirs");
  assert.throws(() => checkPreserved(file, "mine", null), assert.AssertionError);
  checkPreserved(file, "mine", "theirs");
  assert.throws(() => checkPreserved(file, "theirs", "theirs"), /lost local edits/);
  writeFileSync(file.path, "mine");
  assert.throws(() => checkPreserved(file, "mine", "theirs"), /unexpected disk write/);
});
