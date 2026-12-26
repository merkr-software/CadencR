import { resolve } from "node:path";
import { defineConfig } from "vite";
import { thirdPartyLicenses } from "./scripts/third-party-licenses";

const desktopSrc = resolve(__dirname, "../desktop/src");

/** Built one at a time (`--mode <entry>`), so a tab never carries the other's code. */
const ENTRIES: Record<string, string> = {
  index: "src/index.ts",
  markdown: "src/markdown.tsx",
  diff: "src/diff.tsx",
};

/** Library build: desktop UI components with radix/cva/clsx/tailwind-merge/
 *  lucide bundled in; only React stays external (a peer dependency). */
export default defineConfig(({ mode }) => ({
  resolve: {
    alias: [
      { find: "@", replacement: desktopSrc },
      // The diff library takes every language and theme there is.
      { find: /^shiki$/, replacement: resolve(__dirname, "src/diff/shiki.ts") },
      { find: "shiki/wasm", replacement: resolve(__dirname, "src/diff/no-wasm.ts") },
      { find: "@pierre/theming/themes", replacement: resolve(__dirname, "src/diff/no-themes.ts") },
    ],
  },
  oxc: { jsx: { runtime: "automatic" } },
  plugins: [thirdPartyLicenses()],
  build: {
    outDir: "dist",
    emptyOutDir: false,
    minify: false,
    sourcemap: false,
    lib: {
      entry: resolve(__dirname, ENTRIES[mode] ?? `unknown entry ${mode}`),
      formats: ["es"],
      fileName: () => `${mode}.js`,
    },
    rolldownOptions: {
      // Streamdown loads two renderers on demand, which the kit replaces.
      output: { codeSplitting: false },
      external: [/^react($|\/)/, /^react-dom($|\/)/],
      onwarn(warning, warn) {
        // Radix (and a few desktop components) start with "use client", which
        // means nothing in a client bundle.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
    },
  },
}));
