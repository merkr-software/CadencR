import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { exitStatus, startCaptured } from "./captured-process.mjs";

test("output is kept whole, a character cut short included", async () => {
  const lines = [];
  const source = `process.stdout.write("one\\ntwo "); process.stdout.write(Buffer.from([0xc3]))`;
  const { done } = startCaptured([process.execPath, "-e", source], {
    onLine: (line) => lines.push(line),
  });
  const { status, output } = await done;
  assert.equal(status, 0);
  assert.equal(output, "one\ntwo \ufffd");
  assert.deepEqual(lines, ["one", "two \ufffd"]);
});

test("a finished command leaves nothing that keeps the caller waiting", () => {
  const url = pathToFileURL(join(import.meta.dirname, "captured-process.mjs")).href;
  const source = `import { startCaptured } from ${JSON.stringify(url)};
await startCaptured(["true"], {}).done;
console.log(process.getActiveResourcesInfo().filter((name) => name === "Timeout").length);`;
  const args = ["--input-type=module", "-e", source];
  const { stdout, stderr } = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.equal(stdout, "0\n", stderr);
});

test("a signal gives 128 + its number", () => {
  assert.equal(exitStatus({ status: 3, signal: null }), 3);
  assert.equal(exitStatus({ status: null, signal: "SIGINT" }), 130);
  assert.equal(exitStatus({ status: null, signal: "SIGHUP" }), 129);
});
