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

export function isEditorRead(request, service, { feature, name }) {
  if (request.method !== "GET") return false;
  const url = new URL(request.url);
  return (
    url.origin + url.pathname === service + "/api/editor/read" &&
    url.searchParams.get("feature_id") === String(feature.id) &&
    url.searchParams.get("file_path") === name
  );
}

// Hold the renderer's real POST after it chooses a revision, before the service
// can see it. Continue both stages unchanged, including real error responses.
export async function duringWrite(
  state,
  file,
  { baseline = file.original, prepare, trigger, changeDisk, status },
) {
  const paused = [];
  const failures = [];
  const write = state.urls.service + "/api/editor/write";
  const read = state.urls.service + "/api/editor/read";
  let sawRead = false;
  let armed = false;
  const session = await openSession(state.ports.cdp, state.urls.renderer, ({ method, params }) => {
    if (method !== "Fetch.requestPaused") return;
    const { request, requestId } = params;
    if (armed && request.url === write && request.method === "POST") {
      paused.push(params);
      return;
    }
    if (isEditorRead(request, state.urls.service, file)) sawRead = true;
    session.send("Fetch.continueRequest", { requestId }).catch((error) => failures.push(error));
  });
  const next = () => until("editor write for " + file.name, () => paused.shift());
  try {
    // Fetch.enable can resolve before the renderer starts intercepting requests.
    // Prove this session caught the actual file read before the one-shot save.
    await session.send("Fetch.enable", {
      patterns: [{ urlPattern: read + "?*" }, { urlPattern: write }],
    });
    await prepare();
    assert(sawRead, "did not intercept the editor read for " + file.name);
    console.log("Intercepted editor read", file.feature.id, file.name);
    armed = true;
    await trigger();
    const request = await next();
    assert.equal(request.request.method, "POST");
    checkWrite(JSON.parse(request.request.postData), file, baseline);
    assert.equal(readFileSync(file.path, "utf8"), baseline, "disk changed before interception");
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
  assert.equal(paused.length, 0, "unexpected extra editor write");
  if (failures.length) throw new AggregateError(failures, "Could not continue editor requests");
}
