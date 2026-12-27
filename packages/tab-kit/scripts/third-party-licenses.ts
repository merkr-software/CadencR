import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

import { notices, packageRoot, readPackage } from "./notices";
import { packageDir } from "./package-dir.mjs";

/** Packages copied into dist/ by scripts/build.mjs rather than bundled. */
const COPIED_PACKAGES = ["tw-animate-css", "@fontsource-variable/inter"];

/** In the output folder: what the entries built so far bundle. scripts/build.mjs removes it at the end. */
const BUNDLED = ".bundled.json";

/** Writes THIRD_PARTY_LICENSES.txt with the license of every package
 *  bundled into (or copied beside) the kit's output, all entries together. */
export function thirdPartyLicenses(): Plugin {
  let bundled = "";
  return {
    name: "cadencr-third-party-licenses",
    configResolved({ root, build }) {
      bundled = resolve(root, build.outDir, BUNDLED);
    },
    generateBundle(_options, bundle) {
      const roots = new Set<string>(
        existsSync(bundled) ? (JSON.parse(readFileSync(bundled, "utf8")) as string[]) : [],
      );
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of Object.keys(output.modules)) {
          const root = packageRoot(id);
          if (root) roots.add(root);
        }
      }
      for (const name of COPIED_PACKAGES) roots.add(packageDir(name, __dirname));
      writeFileSync(bundled, JSON.stringify([...roots]));
      this.emitFile({
        type: "asset",
        fileName: "THIRD_PARTY_LICENSES.txt",
        source: `Third-party software bundled in @cadencr/tab-kit\n\n${notices([...roots].map(readPackage))}`,
      });
    },
  };
}
