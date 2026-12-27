import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Tests run against the built dist/ (but `markdown.test.tsx`, which reads its
// source): turbo's `@cadencr/tab-kit#test` depends
// on the (cached) build. Running vitest directly needs `pnpm build` first.
export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "../desktop/src") } },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,tsx}"],
    testTimeout: 60_000,
  },
});
