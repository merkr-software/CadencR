// A copy of the files that hold version records, small enough for a test to
// rewrite, or to commit in a repository of its own.
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { workspaceMembers } from "./cargo-workspace.mjs";
import { appVersionFiles, LOCKS, PLUGIN_FILES, TOOL_FILES } from "./release-versions.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

export function copyInto(root, files) {
  for (const file of new Set(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(file, join(root, file));
  }
}

export function versionTree(t) {
  const root = testTempDir(t, "cadencr-release-versions-");
  copyInto(root, [
    "Cargo.toml",
    ...LOCKS.map(({ lock }) => lock),
    ...workspaceMembers(".").map((member) => `${member}/Cargo.toml`),
    ...appVersionFiles(),
    ...Object.values(TOOL_FILES).flat(),
    ...Object.values(PLUGIN_FILES).flat(),
  ]);
  return root;
}
