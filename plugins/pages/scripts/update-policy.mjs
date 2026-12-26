#!/usr/bin/env node
// Writes the official pages' entries in plugins/release-policy.json: the digest of
// every file a release packs or shows, those of dist/ marked as built by CI. Run it
// after `build.mjs`, then review the diff: these digests are what a release is
// allowed to contain.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PAGES } from "./pages.mjs";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const policyPath = join(repo, "plugins/release-policy.json");

/** Every file under `directory`, by its path from there. */
function digests(directory, keep = () => true) {
  const root = join(repo, directory);
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .filter(keep)
    .sort();
  return Object.fromEntries(
    files.map((path) => {
      const sha256 = createHash("sha256")
        .update(readFileSync(join(root, path)))
        .digest("hex");
      const built = path.startsWith("dist/") ? { built: true } : {};
      return [path, { sha256, mode: "100644", ...built }];
    }),
  );
}

const packed = (path) => path === "tab.json" || path === "icon.svg" || path.startsWith("dist/");

const policy = JSON.parse(readFileSync(policyPath, "utf8"));
for (const id of PAGES) {
  const directory = `plugins/pages/${id}`;
  const { version } = JSON.parse(readFileSync(join(repo, directory, "tab.json"), "utf8"));
  const media = `plugins/media/page-${id}`;
  policy.plugins[`page-${id}`] = {
    kind: "page",
    id,
    version,
    source_path: "plugins/pages",
    package: `plugins/pages/package-templates/${id}.json`,
    preparation: "READY",
    payloads: {
      page: { directory, closed_directories: ["dist"], files: digests(directory, packed) },
    },
    media: { manifest: `${media}/media.json`, files: digests(media) },
  };
}
writeFileSync(policyPath, `${JSON.stringify(policy, null, 2)}\n`);
