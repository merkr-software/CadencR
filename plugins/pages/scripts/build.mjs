#!/usr/bin/env node
// Builds every official page into <page>/dist, which is tracked: the release
// preparer packs reviewed blobs and never runs a build. `--check` rebuilds in a
// temporary folder and fails when a tracked file differs from its source.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import { PAGES } from "./pages.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

async function compile(page, outDir) {
  await build({
    root: join(root, page),
    configFile: join(root, "vite.config.ts"),
    logLevel: "warn",
    build: { outDir, emptyOutDir: true },
  });
}

async function contents(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return new Map(
    await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path.slice(directory.length + 1), await readFile(path)];
      }),
    ),
  );
}

async function differences(page) {
  const fresh = await mkdtemp(join(tmpdir(), "cadencr-page-"));
  try {
    await compile(page, fresh);
    const [expected, tracked] = await Promise.all([
      contents(fresh),
      contents(join(root, page, "dist")).catch(() => new Map()),
    ]);
    const names = new Set([...expected.keys(), ...tracked.keys()]);
    return [...names].filter((name) => {
      const [a, b] = [expected.get(name), tracked.get(name)];
      return !a || !b || !a.equals(b);
    });
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

const check = process.argv.includes("--check");
let stale = false;
for (const page of PAGES) {
  if (!check) {
    await compile(page, join(root, page, "dist"));
    console.log(`${page}: built`);
    continue;
  }
  const files = await differences(page);
  stale ||= files.length > 0;
  console.log(files.length ? `${page}: stale ${files.join(", ")}` : `${page}: up to date`);
}
if (stale) {
  console.error("Run `pnpm run build:plugin:pages` and review the compiled files.");
  process.exit(1);
}
