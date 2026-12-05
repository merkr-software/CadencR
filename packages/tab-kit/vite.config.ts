import { resolve } from "node:path";
import { defineConfig } from "vite";
import { thirdPartyLicenses } from "./scripts/third-party-licenses";

const desktopSrc = resolve(__dirname, "../desktop/src");

/** Library build: desktop UI components with radix/cva/clsx/tailwind-merge/
 *  lucide bundled in; only React stays external (a peer dependency). */
export default defineConfig({
  resolve: { alias: { "@": desktopSrc } },
  oxc: { jsx: { runtime: "automatic" } },
  plugins: [thirdPartyLicenses()],
  build: {
    outDir: "dist",
    emptyOutDir: false,
    minify: false,
    sourcemap: false,
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "index.js",
    },
    rolldownOptions: {
      external: [/^react($|\/)/, /^react-dom($|\/)/],
      onwarn(warning, warn) {
        // Radix (and a few desktop components) start with "use client", which
        // means nothing in a client bundle.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
    },
  },
});
