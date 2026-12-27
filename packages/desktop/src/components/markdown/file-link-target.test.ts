// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { formatFileLocation } from "@/components/prompt-editor/file-reference";
import { fileLinkActions, fileLinkDataAttributes, fileLinkTargetAt } from "./file-link-target";

function linkFor(target: Parameters<typeof fileLinkDataAttributes>[0]): HTMLAnchorElement {
  const link = document.createElement("a");
  for (const [name, value] of Object.entries(fileLinkDataAttributes(target))) {
    if (value !== undefined) link.setAttribute(name, value);
  }
  link.append(document.createElement("span"));
  return link;
}

describe("file link target", () => {
  it.each([
    [{ path: "src/a.ts" }, "src/a.ts"],
    [{ path: "src/a.ts", line: 42 }, "src/a.ts:42"],
    [{ path: "/abs/b.rs", line: 3, col: 7 }, "/abs/b.rs:3:7"],
  ])("formats %o as %s", (target, expected) => {
    expect(formatFileLocation(target)).toBe(expected);
  });

  it("reads the link's target back from any node inside it", () => {
    const link = linkFor({ path: "src/a b.ts", line: 12, col: 4 });
    expect(fileLinkTargetAt(link.firstChild)).toEqual({ path: "src/a b.ts", line: 12, col: 4 });
  });

  it("is null off a file link", () => {
    expect(fileLinkTargetAt(document.createElement("p"))).toBeNull();
    expect(fileLinkTargetAt(null)).toBeNull();
  });
});

describe("fileLinkActions", () => {
  it("offers the located copy only for a link with a position, and Open only with an opener", () => {
    expect(fileLinkActions({ path: "a.ts" }, null).map((action) => action.id)).toEqual([
      "copy-path",
    ]);
    expect(fileLinkActions({ path: "a.ts", line: 3 }, () => {}).map((a) => a.id)).toEqual([
      "copy-path",
      "copy-location",
      "open",
    ]);
    expect(
      fileLinkActions(
        { path: "a.ts", line: 3 },
        () => {},
        () => {},
      ).map((a) => a.id),
    ).toEqual(["copy-path", "copy-location", "open", "reveal"]);
  });
});
