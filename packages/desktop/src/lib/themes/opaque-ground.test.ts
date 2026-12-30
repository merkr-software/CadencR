import { describe, expect, it } from "vitest";
import { isOpaqueColor } from "./opaque-ground";

describe("isOpaqueColor", () => {
  it.each([
    "#fff",
    "#FFFF",
    " #111419 ",
    "#111419ff",
    "rgb(17, 20, 25)",
    "rgba(17, 20, 25, 1)",
    "rgb(17 20 25 / 100%)",
    "hsl(210 20% 10%)",
    "oklch(0.96 0.012 85)",
    "oklch(0.96 0.012 85 / 1)",
  ])("reads %s as opaque", (color) => {
    expect(isOpaqueColor(color)).toBe(true);
  });

  it.each([
    "#fff8",
    "#11141980",
    "rgba(17, 20, 25, 0.99)",
    "rgb(17 20 25 / 99%)",
    "oklch(0.18 0.022 262 / 0.55)",
    "oklch(0.18 0.022 262 / none)",
    // Not read for certain: taken as see-through.
    "",
    "transparent",
    "white",
    "#12345",
    "var(--card)",
    "color-mix(in srgb, #fff 50%, transparent)",
  ])("does not take %s as opaque", (color) => {
    expect(isOpaqueColor(color)).toBe(false);
  });
});
