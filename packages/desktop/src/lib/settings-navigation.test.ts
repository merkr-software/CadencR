import { describe, expect, it } from "vitest";
import { showsSettingsSection } from "./settings-navigation";

describe("showsSettingsSection", () => {
  it("is true only on Settings at that section", () => {
    const devices = "machine-devices";
    expect(
      showsSettingsSection({ pathname: "/settings", search: { section: devices } }, devices),
    ).toBe(true);
    expect(
      showsSettingsSection({ pathname: "/settings", search: { section: "general" } }, devices),
    ).toBe(false);
    expect(
      showsSettingsSection({ pathname: "/agents", search: { section: devices } }, devices),
    ).toBe(false);
    expect(showsSettingsSection({ pathname: "/settings", search: {} }, devices)).toBe(false);
  });
});
