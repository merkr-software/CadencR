// Deeper looks at the measured app for memory tests: the Electron main
// process through its Node inspector (`--inspect`), and the renderer's heap
// through CDP (usage, DOM counters, heap snapshots).
import { createWriteStream, statSync } from "node:fs";
import { connectPage, waitForTarget } from "./cdp.mjs";

// Runs in the Electron main process; `require` comes from the inspector's command line API.
const KEEP_VISIBLE = `(() => {
  const { webContents } = require("electron");
  return webContents.getAllWebContents().map((contents) => {
    contents.setBackgroundThrottling(false);
    return { id: contents.id, url: contents.getURL().split("#")[0].slice(-40) };
  });
})()`;

/**
 * Turns background throttling off for every webContents of the main process
 * (launched with `--inspect=<port>`), so an occluded bench window stays
 * `visible` and keeps rendering like a window in front. Returns the contents it changed.
 */
export async function keepRendererVisible(port, timeoutMs = 30_000) {
  const target = await waitForTarget(
    port,
    timeoutMs,
    (entry) => Boolean(entry.webSocketDebuggerUrl),
    {
      pollMs: 200,
      what: "main-process inspector",
    },
  );
  const main = await connectPage(target);
  try {
    // Not a user gesture: the main process has no page to activate.
    return await main.evaluate(KEEP_VISIBLE, { includeCommandLineAPI: true, userGesture: false });
  } finally {
    main.close();
  }
}

/**
 * The renderer's JS heap (`Runtime.getHeapUsage`, no GC forced), its DOM
 * counters and its visibility: what a checkpoint of a long memory test keeps.
 */
export async function rendererMemory(page) {
  const heap = await page.send("Runtime.getHeapUsage");
  const dom = await page.send("Memory.getDOMCounters");
  const view = await page.evaluate(
    "({ visibility: document.visibilityState, route: location.hash.split('?')[0] })",
  );
  const MB = 1024 * 1024;
  return {
    heapUsedMb: heap.usedSize / MB,
    heapTotalMb: heap.totalSize / MB,
    documents: dom.documents,
    nodes: dom.nodes,
    listeners: dom.jsEventListeners,
    ...view,
  };
}

/**
 * Writes a heap snapshot of the renderer to `file` (V8 collects garbage
 * first). Returns the file, its size and the time it took. HeapProfiler is
 * disabled again afterwards: left on, V8 keeps tracking object ids and moves,
 * which held about 40 MB more in the bench renderer at rest and about 300 MB
 * more under five streams. Disabling clears the ids, so two snapshots cannot
 * be matched object by object; compare them by class (`heapDiff`).
 */
export async function takeHeapSnapshot(page, file) {
  const started = Date.now();
  const out = createWriteStream(file);
  let writeError = null;
  out.on("error", (error) => (writeError = error));
  const off = page.on("HeapProfiler.addHeapSnapshotChunk", ({ chunk }) => out.write(chunk));
  try {
    await page.send("HeapProfiler.enable");
    await page.send("HeapProfiler.takeHeapSnapshot", {
      reportProgress: false,
      captureNumericValue: false,
    });
  } finally {
    off();
    await new Promise((resolve) => out.end(resolve));
  }
  await page.send("HeapProfiler.disable");
  if (writeError) throw new Error(`writing ${file}: ${writeError.message}`);
  return { file, mb: statSync(file).size / 1024 / 1024, ms: Date.now() - started };
}
