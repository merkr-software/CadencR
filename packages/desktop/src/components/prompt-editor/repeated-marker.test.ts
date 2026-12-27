import { describe, expect, it } from "vitest";
import { withSingleMarker } from "./repeated-marker";

describe("withSingleMarker", () => {
  it.each([
    ["- ", "- ", "- "],
    ["  - ", "- ", "  - "],
    ["- ", "* ", "* "],
    ["2. ", "2. ", "2. "],
    ["2. ", "5. ", "5. "],
    ["2) ", "10) ", "10) "],
    ["- [ ] ", "- ", "- [ ] "],
    ["- [ ] ", "[x] ", "- [x] "],
    ["3. [ ] ", "4. ", "4. [ ] "],
  ])("on %j, typing %j leaves %j", (written, typed, text) => {
    expect(withSingleMarker(written + typed, written)?.text).toBe(text);
  });

  it.each([
    ["no space yet", "- ", "-"],
    ["another family", "- ", "1. "],
    ["another family, numbered", "1. ", "- "],
    ["a box that makes a task", "- ", "[ ] "],
    ["text before it", "- ", "a - "],
    ["text after it", "- ", "- a"],
    ["a dash in a word", "- ", "-x "],
  ])("leaves %s alone", (_name, written, typed) => {
    expect(withSingleMarker(written + typed, written)).toBeNull();
  });

  it("merges a marker once, so that a nested one can be typed on purpose", () => {
    expect(withSingleMarker("- - ", "- ")?.written).toBeNull();
  });

  it("merges the box typed after the marker", () => {
    expect(withSingleMarker("- [ ] - ", "- [ ] ")?.written).toBe("- [ ] ");
  });
});
