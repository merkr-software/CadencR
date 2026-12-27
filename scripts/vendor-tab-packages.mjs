#!/usr/bin/env node
// Builds @cadencr/tab-sdk and @cadencr/tab-kit, packs them, and copies the
// tarballs to packages/service/resources/plugin-tabs/vendor/, where the
// service embeds them into every custom-tab scaffold (until both packages are
// on npm). Each tarball is checked to install standalone with npm: no
// `workspace:` specifiers and entry points under dist/ that exist.
//
//   node scripts/vendor-tab-packages.mjs               # rebuild both
//   node scripts/vendor-tab-packages.mjs --if-missing  # only when one is absent
//
// Git does not track the tarballs. Release and local app builds rebuild them;
// packages/plugins/build.rs asks for them only when missing, so an edit to a
// desktop component the kit bundles does not recompile the service.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lockPath, withLock } from "./isolated-qa/lock.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(scriptPath));
const VENDOR_DIR = "packages/service/resources/plugin-tabs/vendor";

const PACKAGES = [
  { name: "@cadencr/tab-sdk", dir: "packages/tab-sdk", tarball: "cadencr-tab-sdk.tgz" },
  { name: "@cadencr/tab-kit", dir: "packages/tab-kit", tarball: "cadencr-tab-kit.tgz" },
];

function run(command, args, cwd = repoRoot) {
  // Never let pnpm install dependencies from inside a Cargo build.
  const env = { ...process.env, pnpm_config_verify_deps_before_run: "false" };
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", stdio: "pipe" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

/** Every path a manifest's `exports` map points at. */
function exportTargets(value) {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(exportTargets);
  return [];
}

function verify(tarball, name) {
  const manifest = JSON.parse(run("tar", ["-xzOf", tarball, "package/package.json"]));
  const files = new Set(
    run("tar", ["-tzf", tarball])
      .split("\n")
      .filter(Boolean)
      .map((path) => path.replace(/^package\//, "./")),
  );
  const problems = [];
  if (manifest.name !== name) problems.push(`name is ${manifest.name}`);
  if (JSON.stringify(manifest).includes("workspace:")) problems.push("a workspace: specifier");
  if (manifest.dependencies && Object.keys(manifest.dependencies).length > 0) {
    problems.push(`runtime dependencies ${Object.keys(manifest.dependencies).join(", ")}`);
  }
  if (manifest.scripts?.postinstall || manifest.scripts?.install) problems.push("install scripts");
  for (const target of exportTargets(manifest.exports)) {
    if (!files.has(target)) problems.push(`exports target ${target} is not in the tarball`);
  }
  if (problems.length > 0) throw new Error(`${name} tarball: ${problems.join("; ")}`);
}

/** Replace `path` in one step, and only when its bytes change: its date decides what Cargo recompiles. */
export function writeIfChanged(path, bytes) {
  if (existsSync(path) && readFileSync(path).equals(bytes)) return false;
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, path);
  return true;
}

export const missingTarballs = (vendorDir) =>
  PACKAGES.map((pkg) => join(vendorDir, pkg.tarball)).filter((path) => !existsSync(path));

/** Build, pack and check one package; returns its tarball. */
function pack(pkg) {
  run("pnpm", ["--filter", pkg.name, "run", "build"]);
  const packDir = mkdtempSync(join(tmpdir(), "cadencr-vendor-"));
  try {
    run("pnpm", ["pack", "--pack-destination", packDir], join(repoRoot, pkg.dir));
    const [packed] = readdirSync(packDir).filter((file) => file.endsWith(".tgz"));
    if (!packed) throw new Error(`pnpm pack produced no tarball for ${pkg.name}`);
    verify(join(packDir, packed), pkg.name);
    return readFileSync(join(packDir, packed));
  } finally {
    rmSync(packDir, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args.some((arg) => arg !== "--if-missing")) {
    throw new Error("usage: vendor-tab-packages.mjs [--if-missing]");
  }
  const vendorDir = join(repoRoot, VENDOR_DIR);
  mkdirSync(vendorDir, { recursive: true });
  // Two Cargo builds of one checkout (an editor's and a terminal's) may both find them missing.
  await withLock(lockPath(repoRoot, "tab-packages"), "the tab packages build", () => {
    if (args.includes("--if-missing") && missingTarballs(vendorDir).length === 0) return;
    if (!existsSync(join(repoRoot, "node_modules"))) throw new Error("node_modules is missing");
    for (const pkg of PACKAGES) {
      const changed = writeIfChanged(join(vendorDir, pkg.tarball), pack(pkg));
      console.log(`${pkg.name} → ${VENDOR_DIR}/${pkg.tarball}${changed ? "" : " (unchanged)"}`);
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
