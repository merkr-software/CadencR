import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { startupChunkGroups } from "./renderer-startup-chunks";

type Chunk = Rolldown.OutputChunk;

const PAGES = {
  "index.html": '<script type="module" src="./main.js"></script>',
  "notch.html": '<script type="module" src="./notch.js"></script>',
};

const MODULES = {
  "shared.js": 'export const shared = "shared-module";',
  "notch-only.js": 'export const notchOnly = "notch-only-module";',
  // Imported by the app at startup and by its lazy route, statically for
  // util.js and lazily for helper.js.
  "util.js": 'export const util = "util-module";',
  "helper.js": 'export const helper = "helper-module";',
  "main.js": [
    'import { shared } from "./shared.js";',
    'import { util } from "./util.js";',
    'import { helper } from "./helper.js";',
    "console.log(shared, util, helper);",
    'document.body.onclick = () => import("./route.js").then((m) => m.run());',
  ].join("\n"),
  "route.js": [
    'import { util } from "./util.js";',
    'export async function run() { console.log(util, (await import("./helper.js")).helper); }',
  ].join("\n"),
};

const NOTCH = [
  'import { shared } from "./shared.js";',
  'import { notchOnly } from "./notch-only.js";',
  "console.log(shared, notchOnly);",
];

async function buildFixture(notch: string): Promise<Map<string, Chunk>> {
  const root = mkdtempSync(path.join(os.tmpdir(), "cadencr-startup-chunks-"));
  for (const [name, source] of Object.entries({ ...PAGES, ...MODULES, "notch.js": notch })) {
    writeFileSync(path.join(root, name), source);
  }
  const input = { index: path.join(root, "index.html"), notch: path.join(root, "notch.html") };
  const output = await build({
    root,
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input,
        output: { codeSplitting: { groups: startupChunkGroups(input.index, input.notch) } },
      },
    },
  }).finally(() => rmSync(root, { recursive: true, force: true }));
  const [result] = Array.isArray(output) ? output : [output];
  if (!result || !("output" in result)) throw new Error("expected an in-memory build");
  return new Map(
    result.output
      .filter((item): item is Chunk => item.type === "chunk")
      .map((chunk) => [chunk.fileName, chunk]),
  );
}

function entryChunk(chunks: Map<string, Chunk>, page: string): Chunk {
  const entry = [...chunks.values()].find((chunk) => chunk.facadeModuleId?.endsWith(page));
  if (!entry) throw new Error(`no entry chunk for ${page}`);
  return entry;
}

/** The chunks `page` loads: on a cold load, or ever when `lazy` follows dynamic imports. */
function loads(chunks: Map<string, Chunk>, page: string, lazy = false): Chunk[] {
  const seen = new Map<string, Chunk>();
  const queue = [entryChunk(chunks, page).fileName];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const chunk = chunks.get(name);
    if (!chunk || seen.has(name)) continue;
    seen.set(name, chunk);
    queue.push(...chunk.imports, ...(lazy ? chunk.dynamicImports : []));
  }
  return [...seen.values()];
}

const holding = (chunks: Chunk[], marker: string) =>
  chunks.filter((chunk) => chunk.code.includes(marker)).length;

describe("startupChunkGroups", () => {
  let plainNotch: Promise<Map<string, Chunk>> | undefined;
  const plainNotchBuild = () => (plainNotch ??= buildFixture(NOTCH.join("\n")));

  it("loads the app from its entry chunk plus the chunk it shares with the notch", async () => {
    const chunks = await plainNotchBuild();
    const app = loads(chunks, "index.html");
    const userChunks = app.filter((chunk) => !chunk.name.includes("rolldown-runtime"));
    expect(userChunks).toHaveLength(2);
    const entry = entryChunk(chunks, "index.html");
    expect(entry.code).toContain("util-module");
    expect(entry.code).toContain("helper-module");
    expect(holding(app, "shared-module")).toBe(1);
    expect(holding(app, "notch-only-module")).toBe(0);
  });

  it("keeps the notch off the app's startup chunk", async () => {
    const notch = loads(await plainNotchBuild(), "notch.html");
    expect(holding(notch, "shared-module")).toBe(1);
    expect(holding(notch, "notch-only-module")).toBe(1);
    expect(holding(notch, "util-module")).toBe(0);
  });

  it("never lets the notch load the app's entry through a lazy import", async () => {
    const lazyNotch = [...NOTCH, 'document.body.onclick = () => import("./route.js");'];
    const chunks = await buildFixture(lazyNotch.join("\n"));
    const appEntry = entryChunk(chunks, "index.html");
    expect(loads(chunks, "notch.html", true)).not.toContain(appEntry);
    // What the notch only reaches lazily stays out of its startup.
    const notchStartup = loads(chunks, "notch.html");
    expect(holding(notchStartup, "util-module")).toBe(0);
    expect(holding(notchStartup, "helper-module")).toBe(0);
    expect(appEntry.code).not.toContain("util-module");
    expect(appEntry.code).not.toContain("helper-module");
  });
});
