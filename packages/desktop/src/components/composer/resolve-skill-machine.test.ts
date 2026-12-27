import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mesh/launch-destination", () => ({ resolveAutoForSend: vi.fn() }));

const { machineFlagFor } = await import("./resolve-skill-machine");

describe("machineFlagFor", () => {
  it("writes no flag for the machine that runs the prompt", () => {
    expect(machineFlagFor(undefined, null, "a")).toBeUndefined();
    expect(machineFlagFor("b", "b", "a")).toBeUndefined();
  });

  it("names the client's own machine when another runs the prompt", () => {
    expect(machineFlagFor(undefined, "b", "a")).toBe("a");
    expect(machineFlagFor("c", "b", "a")).toBe("c");
  });

  it("refuses when the client's machine cannot be named for the one running the prompt", () => {
    // Without a flag the other machine would run what was picked for this one.
    expect(() => machineFlagFor(undefined, "b", null)).toThrow(/not loaded/);
  });
});
