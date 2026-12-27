import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { thirdPartyLicenses } from "./scripts/licenses.ts";

// One page per folder; `scripts/build.mjs` builds each with that folder as the
// root. The output is a plain static site with relative URLs, like the page
// `Settings → Plugins → Create plugin` scaffolds.
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss(), thirdPartyLicenses()],
  resolve: { alias: { "@": fileURLToPath(new URL("./github-issues/src", import.meta.url)) } },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Read from the disk, never a network. The diff brings its grammars, in a file of its own.
    chunkSizeWarningLimit: 3_500,
    rolldownOptions: {
      output: {
        // Stable names: the compiled files are reviewed and tracked.
        entryFileNames: "assets/[name].js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
  test: { environment: "happy-dom", include: ["**/*.test.{ts,tsx}"] },
});
