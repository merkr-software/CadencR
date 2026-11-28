import { describe, expect, it } from "vitest";
import configFn from "../electron.vite.config";

describe("electron.vite.config renderer build", () => {
  it("enables minification for production renderer bundles", () => {
    const resolved =
      typeof configFn === "function" ? configFn({ command: "build", mode: "production" }) : configFn;
    expect(resolved.renderer?.build?.minify).toBe("esbuild");
  });
});
