#!/usr/bin/env node
// Type-checks the apps Cadencr writes into a new tab or page
// (packages/service/src/domain/plugin_tabs/scaffold) against the SDK and kit of
// this checkout, with the compiler options their author gets. An author's first
// `npm run build` starts with this same check.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const scaffold = join(root, "../../packages/service/src/domain/plugin_tabs/scaffold");
const APPS = { tab: "src/App.tsx.tmpl", page: "page/App.tsx.tmpl" };

// Inside this package, so the apps resolve its dependencies.
const folder = mkdtempSync(join(root, ".templates-"));
try {
  for (const [kind, app] of Object.entries(APPS)) {
    const project = join(folder, kind);
    mkdirSync(join(project, "src"), { recursive: true });
    copyFileSync(join(scaffold, "tsconfig.json.tmpl"), join(project, "tsconfig.json"));
    copyFileSync(join(scaffold, "src/main.tsx.tmpl"), join(project, "src/main.tsx"));
    copyFileSync(join(scaffold, "src/index.css.tmpl"), join(project, "src/index.css"));
    copyFileSync(join(scaffold, app), join(project, "src/App.tsx"));
    execFileSync("tsc", ["--project", project], { stdio: "inherit" });
    console.log(`${kind} template: ok`);
  }
} catch (error) {
  // `tsc` has printed what is wrong.
  if (typeof error.status !== "number") throw error;
  process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
