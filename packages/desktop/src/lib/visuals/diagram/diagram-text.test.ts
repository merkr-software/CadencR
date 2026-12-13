import { describe, expect, it } from "vitest";
import { clampText, MAX_TEXT_LENGTH, widest, wrapText } from "./diagram-text";

// One unit per character keeps the expectations readable.
const measure = (text: string) => text.length;

describe("wrapText", () => {
  it("keeps short text on one line", () => {
    expect(wrapText("Session router", 20, 2, measure)).toEqual(["Session router"]);
  });

  it("wraps at word boundaries", () => {
    expect(wrapText("axum WebSocket handler", 15, 3, measure)).toEqual([
      "axum WebSocket",
      "handler",
    ]);
  });

  it("ellipsizes the last kept line when text remains", () => {
    expect(wrapText("one two three four five", 9, 2, measure)).toEqual(["one two", "three…"]);
  });

  it("breaks long identifiers at separators and camelCase before cutting characters", () => {
    expect(wrapText("restart_continuations", 12, 3, measure)).toEqual([
      "restart_",
      "continuation",
      "s",
    ]);
    expect(wrapText("session_status", 10, 2, measure)).toEqual(["session_", "status"]);
    expect(wrapText("src/lib/visuals/x.ts", 9, 3, measure)).toEqual([
      "src/lib/",
      "visuals/",
      "x.ts",
    ]);
    expect(wrapText("settingsStoreWatcher", 10, 3, measure)).toEqual([
      "settings",
      "Store",
      "Watcher",
    ]);
    expect(wrapText("themes·plugin_tabs", 8, 3, measure)).toEqual(["themes·", "plugin_", "tabs"]);
  });

  it("cuts by character only a segment that is still too wide", () => {
    expect(wrapText("abcdefghijkl", 5, 3, measure)).toEqual(["abcde", "fghij", "kl"]);
  });

  it("returns no lines for blank text", () => {
    expect(wrapText("   ", 10, 2, measure)).toEqual([]);
  });
});

describe("clampText", () => {
  it("keeps short text and cuts long text with an ellipsis, never inside a surrogate pair", () => {
    expect(clampText("short")).toBe("short");
    const emoji = `${"a".repeat(MAX_TEXT_LENGTH - 1)}😀tail`;
    expect(clampText(emoji)).toBe(`${"a".repeat(MAX_TEXT_LENGTH - 1)}…`);
    expect(clampText("b".repeat(MAX_TEXT_LENGTH + 5))).toBe(`${"b".repeat(MAX_TEXT_LENGTH)}…`);
  });
});

describe("widest", () => {
  it("measures the widest text, and 0 for none", () => {
    expect(widest(["ab", "abcd", "a"], measure)).toBe(4);
    expect(widest([], measure)).toBe(0);
  });
});
