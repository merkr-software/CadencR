import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import configFn from "../electron.vite.config";

function rendererConfig() {
  const resolved =
    typeof configFn === "function" ? configFn({ command: "build", mode: "production" }) : configFn;
  if (resolved instanceof Promise) throw new Error("expected a synchronous config");
  return resolved.renderer;
}

/** Minifies `css` the way the renderer build does. */
async function minifiedCss(css: string): Promise<string> {
  const root = mkdtempSync(path.join(os.tmpdir(), "cadencr-renderer-css-"));
  writeFileSync(path.join(root, "style.css"), css);
  writeFileSync(path.join(root, "index.js"), 'import "./style.css";');
  const renderer = rendererConfig();
  const output = await build({
    root,
    configFile: false,
    logLevel: "silent",
    css: renderer?.css,
    build: {
      write: false,
      // electron-vite targets the bundled Chrome alone, which Vite also
      // minifies CSS for unless `cssTarget` says otherwise.
      target: "chrome148",
      minify: renderer?.build?.minify,
      cssTarget: renderer?.build?.cssTarget,
      rolldownOptions: { input: path.join(root, "index.js") },
    },
  }).finally(() => rmSync(root, { recursive: true, force: true }));
  const [result] = Array.isArray(output) ? output : [output];
  if (!result || !("output" in result)) throw new Error("expected an in-memory build");
  const asset = result.output.find((item) => item.fileName.endsWith(".css"));
  if (asset?.type !== "asset") throw new Error("expected a CSS asset");
  return String(asset.source);
}

describe("electron.vite.config renderer build", () => {
  it("enables minification for production renderer bundles", () => {
    expect(rendererConfig()?.build?.minify).toBe("oxc");
  });

  it("keeps the prefixed declarations Safari remote clients need", async () => {
    const css = await minifiedCss(
      ".frost { backdrop-filter: blur(8px); }\n.inert { user-select: none; }",
    );
    expect(css).toMatch(/[{;]backdrop-filter:blur\(8px\)/);
    expect(css).toContain("-webkit-backdrop-filter:blur(8px)");
    expect(css).toContain("-webkit-user-select:none");
  });

  it("leaves light-dark() to follow the color-scheme injected themes set", async () => {
    const css = await minifiedCss(".control { border-color: light-dark(#111, #eee); }");
    expect(css).toContain("light-dark(#111,#eee)");
    expect(css).not.toContain("--lightningcss-light");
  });
});
