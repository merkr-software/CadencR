import { describe, expect, it } from "vitest";
import configFn from "../electron.vite.config";

describe("electron.vite.config renderer build", () => {
  it("enables minification for production renderer bundles", () => {
    const resolved =
      typeof configFn === "function"
        ? configFn({ command: "build", mode: "production" })
        : configFn;
    expect(resolved.renderer?.build?.minify).toBe("esbuild");
  });

  it("groups lucide-react icons into a single shared chunk", () => {
    const resolved =
      typeof configFn === "function"
        ? configFn({ command: "build", mode: "production" })
        : configFn;
    const output = resolved.renderer?.build?.rollupOptions?.output;
    const manualChunks =
      output && !Array.isArray(output) && typeof output.manualChunks === "function"
        ? output.manualChunks
        : undefined;
    expect(manualChunks).toBeTypeOf("function");
    expect(
      manualChunks?.("/repo/node_modules/lucide-react/dist/esm/icons/shield.js", {} as never),
    ).toBe("lucide-icons");
    expect(
      manualChunks?.(
        "C:\\repo\\node_modules\\lucide-react\\dist\\esm\\icons\\shield.js",
        {} as never,
      ),
    ).toBe("lucide-icons");
    expect(manualChunks?.("/repo/src/components/App.tsx", {} as never)).toBeUndefined();
  });
});
