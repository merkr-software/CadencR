import assert from "node:assert/strict";
import test from "node:test";
import { featureDrift, parseTree } from "./check-cargo-features.mjs";

const WORKSPACE = parseTree(
  [
    "cadencr-host v1.0.0 (/repo/packages/host)|",
    "tokio v1.54.1|default,fs,test-util",
    "tokio v1.54.1|default,fs,test-util (*)",
    "num-traits v0.2.19|default,std",
    "num-traits v0.2.19|std",
    "",
  ].join("\n"),
);

test("a package keeps every feature set it is built with", () => {
  assert.deepEqual([...WORKSPACE.get("num-traits v0.2.19")], ["default,std", "std"]);
  assert.deepEqual([...WORKSPACE.get("tokio v1.54.1")], ["default,fs,test-util"]);
  assert.deepEqual([...WORKSPACE.get("cadencr-host v1.0.0")], [""]);
});

test("a selection built from the workspace's feature sets does not drift", () => {
  const selection = parseTree("tokio v1.54.1|default,fs,test-util\nnum-traits v0.2.19|std\n");
  assert.deepEqual(featureDrift(selection, WORKSPACE), []);
});

test("a feature set the workspace never uses is reported against the closest one", () => {
  const selection = parseTree("tokio v1.54.1|default,fs,net\nnum-traits v0.2.19|\n");
  assert.deepEqual(featureDrift(selection, WORKSPACE), [
    { name: "tokio v1.54.1", missing: ["test-util"], extra: ["net"] },
    { name: "num-traits v0.2.19", missing: ["std"], extra: [] },
  ]);
});
