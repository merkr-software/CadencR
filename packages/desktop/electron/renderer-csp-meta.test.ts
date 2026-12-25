import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";
import { resolveRendererCspDevelopment } from "./main/csp";
import { rendererCspMetaPlugin } from "./renderer-csp-meta";

async function builtPages(): Promise<Map<string, string>> {
  const root = mkdtempSync(path.join(os.tmpdir(), "cadencr-renderer-csp-"));
  writeFileSync(
    path.join(root, "index.html"),
    '<!doctype html><html><head><title>App</title></head><body><script type="module" src="./main.js"></script></body></html>',
  );
  writeFileSync(path.join(root, "main.js"), 'document.title = "loaded";');
  const output = await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [rendererCspMetaPlugin(true, resolveRendererCspDevelopment({}))],
    build: { write: false },
  }).finally(() => rmSync(root, { recursive: true, force: true }));
  const [result] = Array.isArray(output) ? output : [output];
  if (!result || !("output" in result)) throw new Error("expected an in-memory build");
  return new Map(
    result.output.flatMap((item) =>
      item.type === "asset" && item.fileName.endsWith(".html")
        ? [[item.fileName, String(item.source)] as const]
        : [],
    ),
  );
}

it("keeps the desktop policy out of the page remote browsers get", async () => {
  const pages = await builtPages();
  const desktop = pages.get("index.html") ?? "";
  const remote = pages.get("remote.html") ?? "";

  expect(desktop).toContain('http-equiv="Content-Security-Policy"');
  expect(desktop).toContain("frame-src http://127.0.0.1:5004");
  expect(remote).not.toContain("Content-Security-Policy");
  expect(remote).not.toContain("127.0.0.1");
  // Otherwise the same page, built scripts included.
  const entry = /src="[^"]*\/assets\/[^"]+\.js"/.exec(desktop)?.[0] ?? "missing entry";
  expect(remote).toContain(entry);
  expect(remote).toContain("<title>App</title>");
});
