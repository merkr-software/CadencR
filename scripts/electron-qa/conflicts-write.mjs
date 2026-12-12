import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { openSession } from "../isolated-qa/cdp.mjs";
import { until } from "./driver.mjs";

export function checkWrite(data, { feature, name, draft }, baseline) {
  assert.equal(data.feature_id, feature.id);
  assert.equal(data.file_path, name);
  assert.equal(data.content, draft);
  assert.equal(data.expected_revision, createHash("sha256").update(baseline).digest("hex"));
}

export function checkPreserved({ path, draft }, buffer, disk) {
  assert.equal(buffer, draft, "lost local edits");
  if (disk === null) assert.throws(() => lstatSync(path), { code: "ENOENT" });
  else assert.equal(readFileSync(path, "utf8"), disk, "unexpected disk write");
}

// Hold the renderer's real POST after it chooses a revision, before the service
// can see it. Continue both stages unchanged, including real error responses.
export async function duringWrite(
  state,
  file,
  { baseline = file.original, trigger, changeDisk, status },
) {
  const paused = [];
  const session = await openSession(state.ports.cdp, state.urls.renderer, ({ method, params }) => {
    if (method === "Fetch.requestPaused") paused.push(params);
  });
  const urlPattern = state.urls.service + "/api/editor/write";
  const next = () => until("editor write for " + file.name, () => paused.shift());
  try {
    await session.send("Fetch.enable", { patterns: [{ urlPattern }] });
    await trigger();
    let request = await next();
    if (request.request.method === "OPTIONS") {
      await session.send("Fetch.continueRequest", { requestId: request.requestId });
      request = await next();
    }
    assert.equal(request.request.method, "POST");
    checkWrite(JSON.parse(request.request.postData), file, baseline);
    changeDisk();
    const { requestId } = request;
    await session.send("Fetch.continueRequest", { requestId, interceptResponse: true });
    const response = await next();
    assert.equal(response.requestId, requestId);
    assert.equal(response.responseStatusCode, status);
    await session.send("Fetch.continueRequest", { requestId });
    console.log("Editor write", file.name, status);
  } finally {
    try {
      await session.send("Fetch.disable");
    } finally {
      session.close();
    }
  }
}
