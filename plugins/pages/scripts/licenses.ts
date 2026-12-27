import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

import {
  listedIn,
  notices,
  packageRoot,
  readPackage,
} from "../../../packages/tab-kit/scripts/notices.ts";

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
      const kit = readFileSync(
        join(
          dirname(createRequire(import.meta.url).resolve("@cadencr/tab-kit/package.json")),
          "dist/THIRD_PARTY_LICENSES.txt",
        ),
        "utf8",
      );
      const known = listedIn(kit);
      const own = [...roots].map(readPackage).filter(({ id }) => !known.has(id));
      this.emitFile({
        type: "asset",
        fileName: "THIRD_PARTY_LICENSES.txt",
        source: `Third-party software bundled in this page\n\n${notices(own)}\n${kit}`,
      });
    },
  };
}
