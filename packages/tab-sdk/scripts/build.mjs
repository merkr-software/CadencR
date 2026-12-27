#!/usr/bin/env node
// Builds dist/: ESM + .d.ts emitted by tsc from src/ (tests excluded).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stagedDist } from "../../../scripts/staged-dist.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
// The vendoring flow builds without running tests, so the build itself guards
// the version sent in `hello` (protocol.test.ts asserts the same at runtime).
const versionSource = readFileSync(join(root, "src/version.ts"), "utf8");
if (!versionSource.includes(`export const SDK_VERSION = "${pkg.version}";`)) {
  console.error(`src/version.ts does not match package.json version ${pkg.version}`);
  process.exit(1);
}

const { next, publish } = stagedDist(join(root, "dist"));
// TypeScript 7 exports its manifest, not its executable.
const tsc = join(dirname(require.resolve("typescript/package.json")), "bin/tsc");
const args = [tsc, "-p", "tsconfig.build.json", "--outDir", next];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
if (result.status !== 0) process.exit(result.status ?? 1);
publish();
