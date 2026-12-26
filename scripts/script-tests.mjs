// The root script tests, in the groups the pre-commit hook runs apart.
//
//   node scripts/script-tests.mjs repository   # every file GROUPS does not list
//   node scripts/script-tests.mjs publishing   # plugin releases
//   node scripts/script-tests.mjs registry     # what runs the compiled `cadencr` CLI
//
// The publishing group is slow and never reads the application's
// sources, so a commit that only changes those skips it. The registry group
// builds the CLI, and would wait for the Cargo lock beside the Rust tests.
// `pnpm run test:scripts` runs all three.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exitStatus } from "./captured-process.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const scriptsDir = dirname(scriptPath);

const REPOSITORY = "repository";
// `file -> group`. What each group reads is a rule of scripts/pre-commit-inputs.mjs:
// check a file against it before listing it here.
const GROUPS = new Map([
  ["marketplace-keys.test.mjs", "registry"],
  ["marketplace-registry.test.mjs", "registry"],
  ["official-plugin-author.test.mjs", "publishing"],
  ["official-plugin-built.test.mjs", "publishing"],
  ["official-plugin-cleanup.test.mjs", "publishing"],
  ["official-plugin-lsp.test.mjs", "publishing"],
  ["official-plugin-media-rejections.test.mjs", "publishing"],
  ["official-plugin-media.test.mjs", "publishing"],
  ["official-plugin-native-tab.test.mjs", "publishing"],
  ["official-plugin-release.test.mjs", "publishing"],
]);
export const SCRIPT_TEST_GROUPS = [REPOSITORY, ...new Set(GROUPS.values())];

/** The test files of `group`, relative to the repository root. */
export function scriptTests(group, names = readdirSync(scriptsDir)) {
  if (!SCRIPT_TEST_GROUPS.includes(group)) {
    throw new Error(`usage: script-tests.mjs <${SCRIPT_TEST_GROUPS.join("|")}>`);
  }
  return names
    .filter((name) => /\.test\.m[jt]s$/.test(name))
    .filter((name) => (GROUPS.get(name) ?? REPOSITORY) === group)
    .toSorted()
    .map((name) => `scripts/${name}`);
}

function main() {
  // `spec` repeats the failures at the end; without a terminal Node defaults to TAP.
  const args = ["--test", "--test-reporter=spec", ...scriptTests(process.argv[2])];
  const result = spawnSync(process.execPath, args, {
    cwd: dirname(scriptsDir),
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return exitStatus(result);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
