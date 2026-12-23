import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import type { Plugin } from "vite";

const MARKER = `${sep}node_modules${sep}`;

/** The package a bundled module comes from; `null` for this workspace's own code. */
function packageRoot(file: string): string | null {
  const at = file.lastIndexOf(MARKER);
  if (at === -1) return null;
  const parts = file.slice(at + MARKER.length).split(sep);
  const depth = parts[0]?.startsWith("@") ? 2 : 1;
  return file.slice(0, at + MARKER.length) + parts.slice(0, depth).join(sep);
}

function notice(root: string): string {
  const { name, version, license } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ) as { name: string; version: string; license?: string };
  const file = readdirSync(root).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
  const text = file
    ? readFileSync(join(root, file), "utf8").trim()
    : `No license text shipped. Source: https://www.npmjs.com/package/${name}`;
  return `## ${name}@${version} (${license ?? "license not declared"})\n\n${text}\n`;
}

/**
 * Writes `dist/THIRD_PARTY_LICENSES.txt`: the published archive carries other
 * people's code, the kit's fonts and components included.
 */
export function thirdPartyLicenses(): Plugin {
  return {
    name: "cadencr-page-licenses",
    generateBundle(_options, bundle) {
      const roots = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of Object.keys(output.modules)) {
          const root = packageRoot(id.replace(/[?].*$/, ""));
          if (root) roots.add(root);
        }
      }
      const kit = dirname(createRequire(import.meta.url).resolve("@cadencr/tab-kit/package.json"));
      this.emitFile({
        type: "asset",
        fileName: "THIRD_PARTY_LICENSES.txt",
        source: [
          "Third-party software bundled in this page\n",
          ...[...roots].sort().map(notice),
          readFileSync(join(kit, "dist/THIRD_PARTY_LICENSES.txt"), "utf8"),
        ].join("\n"),
      });
    },
  };
}
