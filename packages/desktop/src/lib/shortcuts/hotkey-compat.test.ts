// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { canonicalHotkeyKey, isTypingIntoField } from "./hotkey-compat";

describe("canonicalHotkeyKey", () => {
  it("maps aliases and any casing to the engine key names", () => {
    expect(canonicalHotkeyKey("esc")).toBe("Escape");
    expect(canonicalHotkeyKey("ESCAPE")).toBe("Escape");
    expect(canonicalHotkeyKey("return")).toBe("Enter");
    expect(canonicalHotkeyKey("down")).toBe("ArrowDown");
    expect(canonicalHotkeyKey("pageup")).toBe("PageUp");
    expect(canonicalHotkeyKey("f12")).toBe("F12");
  });

  it("leaves characters and project tokens alone", () => {
    for (const key of ["A", "1", "/", "Plus", "?"]) expect(canonicalHotkeyKey(key)).toBe(key);
  });
});

describe("isTypingIntoField", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  function keyFrom(element: HTMLElement): KeyboardEvent {
    document.body.append(element);
    element.focus();
    const event = new KeyboardEvent("keydown", { key: "a", bubbles: true });
    element.dispatchEvent(event);
    return event;
  }

  it("treats text fields, selects and contenteditable as typing", () => {
    expect(isTypingIntoField(keyFrom(document.createElement("input")))).toBe(true);
    expect(isTypingIntoField(keyFrom(document.createElement("textarea")))).toBe(true);
    expect(isTypingIntoField(keyFrom(document.createElement("select")))).toBe(true);
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    expect(isTypingIntoField(keyFrom(editable))).toBe(true);
  });

  it("lets keys through on buttons and ARIA widgets", () => {
    const button = document.createElement("input");
    button.type = "button";
    expect(isTypingIntoField(keyFrom(button))).toBe(false);
    const combobox = document.createElement("button");
    combobox.setAttribute("role", "combobox");
    expect(isTypingIntoField(keyFrom(combobox))).toBe(false);
  });
});
