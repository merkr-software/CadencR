#!/usr/bin/env node
// Builds every official page into <page>/dist, which Git ignores. A release packs the
// files CI builds, whose SHA-256 plugins/release-policy.json reviews ("Built payloads"
// in plugins/RELEASING.md). `--check` builds aside and fails when a digest differs;
// with `--tag` and `--store`, it does so for the page of that release tag and writes
// its files, each named by its SHA-256, for the author workflow.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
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

/** Every file a fresh build makes, by its path in the plugin's folder. */
async function builtFiles(page) {
  const directory = await mkdtemp(join(tmpdir(), "cadencr-page-"));
  try {
    await compile(page, directory);
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile());
    return await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        const data = await readFile(path);
        const sha256 = createHash("sha256").update(data).digest("hex");
        return { name: `dist/${path.slice(directory.length + 1)}`, data, sha256 };
      }),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The names whose built and reviewed digests differ, missing ones included. */
function differences(files, entry) {
  const reviewed = new Map(
    Object.entries(entry.payloads.page.files)
      .filter(([, file]) => file.built)
      .map(([name, file]) => [name, file.sha256]),
  );
  const names = new Set([...files.map((file) => file.name), ...reviewed.keys()]);
  const built = new Map(files.map((file) => [file.name, file.sha256]));
  return [...names].filter((name) => built.get(name) !== reviewed.get(name));
}

async function check({ tag, store }) {
  const policy = JSON.parse(await readFile(join(root, "../release-policy.json"), "utf8"));
  const entries = PAGES.map((page) => ({ page, entry: policy.plugins[`page-${page}`] }));
  const checked = tag
    ? entries.filter(({ page, entry }) => tag === `plugins/page-${page}/v${entry.version}`)
    : entries;
  if (checked.length === 0) throw new Error(`${tag} is not the release tag of an official page`);
  let stale = false;
  for (const { page, entry } of checked) {
    const files = await builtFiles(page);
    const names = differences(files, entry);
    stale ||= names.length > 0;
    console.log(names.length ? `${page}: differs ${names.join(", ")}` : `${page}: as reviewed`);
    if (store && names.length === 0) {
      await mkdir(store);
      await Promise.all(files.map(({ sha256, data }) => writeFile(join(store, sha256), data)));
    }
  }
  if (stale) {
    console.error(
      "Run `pnpm run update:plugin:pages` and commit the new digests of plugins/release-policy.json.",
    );
    process.exitCode = 1;
  }
}

const { values } = parseArgs({
  options: { check: { type: "boolean" }, tag: { type: "string" }, store: { type: "string" } },
});
if (Boolean(values.tag) !== Boolean(values.store) || (values.tag && !values.check)) {
  throw new Error("usage: build.mjs [--check [--tag <release tag> --store <new folder>]]");
}
if (values.check) {
  await check(values);
} else {
  for (const page of PAGES) {
    await compile(page, join(root, page, "dist"));
    console.log(`${page}: built`);
  }
}
