// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { recordKeyPress, type RecordedCombo } from "@/lib/shortcuts/combo";

import { findLayoutConflict, parseLayoutShortcuts, withLayoutShortcut } from "./layout-shortcuts";

describe("parseLayoutShortcuts", () => {
  it("reads unset as nothing bound", () => {
    expect(parseLayoutShortcuts(null)).toEqual({ shortcuts: {}, error: null });
    expect(parseLayoutShortcuts("")).toEqual({ shortcuts: {}, error: null });
  });

  it("reads stored bindings", () => {
    expect(parseLayoutShortcuts('{"3":["mod","alt","1"]}')).toEqual({
      shortcuts: { "3": ["mod", "alt", "1"] },
      error: null,
    });
  });

  it("binds nothing from an unreadable value and says why", () => {
    expect(parseLayoutShortcuts("{nope")).toMatchObject({ shortcuts: {} });
    expect(parseLayoutShortcuts("{nope").error).toBeTruthy();
    expect(parseLayoutShortcuts('{"x":["mod","1"]}').error).toMatch(/saved layout id/);
    expect(parseLayoutShortcuts('{"3":["1"]}').error).toMatch(/saved layout id/);
  });
});

describe("withLayoutShortcut", () => {
  it("binds, rebinds and unbinds one layout without touching the others", () => {
    const one = withLayoutShortcut({}, 1, ["mod", "alt", "1"]);
    const two = withLayoutShortcut(one, 2, ["mod", "alt", "2"]);
    expect(withLayoutShortcut(two, 1, ["mod", "alt", "9"])).toEqual({
      "1": ["mod", "alt", "9"],
      "2": ["mod", "alt", "2"],
    });
    expect(withLayoutShortcut(two, 1, null)).toEqual({ "2": ["mod", "alt", "2"] });
    expect(one).toEqual({ "1": ["mod", "alt", "1"] });
  });
});

describe("findLayoutConflict", () => {
  function press(mods: { shiftKey?: boolean }): RecordedCombo {
    const event = new KeyboardEvent("keydown", {
      key: "∞",
      code: "Digit5",
      keyCode: 53,
      metaKey: true,
      altKey: true,
      ...mods,
    });
    const recorded = recordKeyPress(event, true);
    if (recorded.status !== "recorded") throw new Error(recorded.status);
    return recorded.combo;
  }

  it("names the other layout the same press applies, however it is spelled", () => {
    // ⌘⌥5 lets Shift through, so it and ⌘⌥⇧5 both fire on ⌘⌥⇧5.
    expect(findLayoutConflict({ "1": ["mod", "alt", "shift", "5"] }, 2, press({}))).toBe(1);
    expect(findLayoutConflict({ "1": ["alt", "mod", "5"] }, 2, press({ shiftKey: true }))).toBe(1);
    expect(findLayoutConflict({ "1": ["mod", "alt", "5"] }, 1, press({}))).toBeNull();
    expect(findLayoutConflict({ "1": ["mod", "alt", "6"] }, 2, press({}))).toBeNull();
  });
});
