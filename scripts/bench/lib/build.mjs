// Builds the Cadencr app the bench measures: a packaged macOS app of one git
// ref, built in a scratch worktree under the bench root (never in a branch
// checkout), with its own name, bundle id and service port so it runs next
// to the user's Cadencr without sharing a lock, a port or a data folder.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  applyPortPatch,
  assertBuiltBundle,
  BENCH_PORT,
  SHIPPED_PORT,
  undoLeftoverPatch,
} from "./patch.mjs";

export const BENCH_PRODUCT = "Cadencr Bench";
export const BENCH_APP_ID = "com.cadencr.bench";
const SHIPPED_PRODUCT = "Cadencr";
const SHIPPED_APP_ID = "com.cadencr.desktop";

/** Build variables that switch on telemetry or pinned catalogs: never in a bench build. */
const BUILD_VARIABLE = /^CADENCR_((MANAGED|REGISTRY)_[A-Z0-9_]+|SENTRY_DSN|POSTHOG_(KEY|HOST))$/;

function run(command, args, { cwd, env, capture = false }) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = capture ? `\n${result.stderr}` : "";
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}${detail}`);
  }
  return capture ? result.stdout.trim() : "";
}

function git(cwd, ...args) {
  return run("git", args, { cwd, capture: true });
}

/** Resolves `ref` in the repository that holds this script. */
export function resolveRef(repoRoot, ref) {
  return git(repoRoot, "rev-parse", "--verify", `${ref}^{commit}`);
}

/** A detached scratch worktree of `sha`; refuses one that holds changes. */
export function prepareWorktree(repoRoot, srcDir, sha) {
  if (!existsSync(srcDir)) {
    mkdirSync(path.dirname(srcDir), { recursive: true });
    git(repoRoot, "worktree", "add", "--detach", srcDir, sha);
    return;
  }
  const common = git(srcDir, "rev-parse", "--git-common-dir");
  const ours = git(repoRoot, "rev-parse", "--git-common-dir");
  if (path.resolve(srcDir, common) !== path.resolve(repoRoot, ours)) {
    throw new Error(`${srcDir} is not a worktree of this repository`);
  }
  const dirty = git(srcDir, "diff", "--name-only", "HEAD");
  if (dirty) {
    if (!undoLeftoverPatch(srcDir, dirty.split("\n"))) {
      throw new Error(`${srcDir} has local changes; the bench never discards them:\n${dirty}`);
    }
  }
  git(srcDir, "checkout", "--quiet", "--detach", sha);
}

function buildEnv() {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (BUILD_VARIABLE.test(name)) delete env[name];
  // Skip certificate discovery so the bench app never signs with a personal
  // Developer ID from the login keychain (which would fail `signatureOf`).
  env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  return env;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function builtApp(desktopDir) {
  const dist = path.join(desktopDir, "dist-electron", "mac-arm64");
  const app = path.join(dist, `${BENCH_PRODUCT}.app`);
  if (!existsSync(app)) throw new Error(`electron-builder produced no ${app}`);
  return app;
}

function plistValue(appPath, key) {
  return run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, `${appPath}/Contents/Info.plist`], {
    capture: true,
  });
}

/** Reads one file of an asar archive (Chromium pickle header, then JSON index). */
export function readAsarFile(asarPath, name) {
  const archive = readFileSync(asarPath);
  const headerSize = archive.readUInt32LE(4);
  const jsonLength = archive.readUInt32LE(12);
  const header = JSON.parse(archive.toString("utf8", 16, 16 + jsonLength));
  const entry = header.files?.[name];
  if (!entry || entry.unpacked) throw new Error(`${name} is not packed in ${asarPath}`);
  const start = 8 + headerSize + Number(entry.offset);
  return archive.toString("utf8", start, start + entry.size);
}

function asarProductName(appPath) {
  const asar = path.join(appPath, "Contents", "Resources", "app.asar");
  return JSON.parse(readAsarFile(asar, "package.json")).productName ?? "";
}

/** The bench build must keep Electron's ad-hoc signature (via CSC_IDENTITY_AUTO_DISCOVERY=false), never a personal identity. */
function signatureOf(appPath) {
  const shown = spawnSync("codesign", ["-dv", appPath], { encoding: "utf8" });
  if (shown.status !== 0) throw new Error(`codesign -dv: ${shown.stderr.trim()}`);
  if (!/^Signature=adhoc$/m.test(shown.stderr))
    throw new Error(`the bench app is not ad-hoc signed:\n${shown.stderr}`);
  return "adhoc";
}

function verifyApp(appPath) {
  const bundleId = plistValue(appPath, "CFBundleIdentifier");
  if (bundleId !== BENCH_APP_ID) throw new Error(`bundle id is ${bundleId}, not ${BENCH_APP_ID}`);
  const product = asarProductName(appPath);
  if (product !== BENCH_PRODUCT) {
    throw new Error(`app.asar productName is "${product}": userData would collide`);
  }
  return {
    bundleId,
    version: plistValue(appPath, "CFBundleShortVersionString"),
    executable: plistValue(appPath, "CFBundleExecutable"),
    signature: signatureOf(appPath),
    // electron-updater checks for updates only with this file in the bundle.
    updaterConfig: existsSync(path.join(appPath, "Contents", "Resources", "app-update.yml")),
  };
}

function compileSteps(srcDir, env) {
  // Low priority: other work shares this machine, and the build is not measured.
  const pnpm = (...args) =>
    run("nice", ["-n", "10", "node", "scripts/toolchain-env.mjs", "--", "pnpm", ...args], {
      cwd: srcDir,
      env,
    });
  pnpm("install", "--frozen-lockfile");
  // Release sidecar for the host arch, its bundled CLI, the same profile CI ships.
  pnpm("--filter", "@cadencr/service", "run", "build");
  pnpm("--filter", "@cadencr/desktop", "run", "ensure:electron");
  pnpm("--filter", "@cadencr/desktop", "exec", "node", "./scripts/electron-vite.mjs", "build");
  const mainDir = path.join(srcDir, "packages", "desktop", "out", "main");
  assertBuiltBundle(
    mainDir,
    readdirSync(mainDir).filter((file) => file.endsWith(".js")),
  );
  const desktopDir = path.join(srcDir, "packages", "desktop");
  rmSync(path.join(desktopDir, "dist-electron"), { recursive: true, force: true });
  pnpm(
    "--filter",
    "@cadencr/desktop",
    "exec",
    "electron-builder",
    "--config",
    "electron-builder.local.yml",
    "--dir",
    "--arm64",
    `-c.productName=${BENCH_PRODUCT}`,
    `-c.extraMetadata.productName=${BENCH_PRODUCT}`,
    `-c.appId=${BENCH_APP_ID}`,
  );
  return builtApp(desktopDir);
}

/**
 * Builds `ref` into `<root>/apps/<sha>/Cadencr Bench.app` and returns its
 * build record. Reuses an existing build of the same commit.
 */
export function buildApp({ repoRoot, root, ref, force = false }) {
  const sha = resolveRef(repoRoot, ref);
  const appDir = path.join(root, "apps", sha.slice(0, 12));
  const recordPath = path.join(appDir, "build.json");
  if (!force && existsSync(recordPath)) return JSON.parse(readFileSync(recordPath, "utf8"));
  const srcDir = path.join(root, "src");
  prepareWorktree(repoRoot, srcDir, sha);
  const env = buildEnv();
  const restore = applyPortPatch(srcDir);
  let built;
  try {
    built = compileSteps(srcDir, env);
  } finally {
    restore();
  }
  const facts = verifyApp(built);
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });
  const appPath = path.join(appDir, `${BENCH_PRODUCT}.app`);
  run("ditto", [built, appPath], {});
  const record = {
    ref,
    sha,
    builtAt: new Date().toISOString(),
    appPath,
    ...facts,
    executableSha256: sha256File(path.join(appPath, "Contents", "MacOS", facts.executable)),
    serviceSha256: sha256File(path.join(appPath, "Contents", "Resources", "cadencr-service")),
    port: BENCH_PORT,
    differencesFromShipped: [
      `service port ${SHIPPED_PORT} -> ${BENCH_PORT} (sidecar-port.ts, cli SERVICE_PORT)`,
      `productName "${SHIPPED_PRODUCT}" -> "${BENCH_PRODUCT}" (userData folder and lock)`,
      `appId ${SHIPPED_APP_ID} -> ${BENCH_APP_ID}`,
      "electron-builder.local.yml + CSC_IDENTITY_AUTO_DISCOVERY=false: ad-hoc signature, no hardened runtime, no notarization",
      "arm64 only, no telemetry or managed-catalog build variables",
    ],
  };
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}
