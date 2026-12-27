import { describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ isMac: true }));
vi.mock("./format", () => ({
  get PLATFORM_IS_MAC() {
    return platform.isMac;
  },
}));

describe("starting a grid from the keyboard", () => {
  it.each([
    [true, ["mod", "alt", "t"]],
    // Ctrl+Alt+T is the system's terminal there.
    [false, ["mod", "alt", "shift", "t"]],
  ])("leaves the system its own keys, isMac=%s", async (isMac, keys) => {
    platform.isMac = isMac;
    vi.resetModules();
    const { AGENTS_SHORTCUTS } = await import("./entries-agents");
    expect(AGENTS_SHORTCUTS.find(({ id }) => id === "agents-new-grid")?.keys).toEqual(keys);
  });
});
