import { describe, expect, it } from "vitest";
import { readFileResponseFromContent } from "./editor-file-cache";

describe("saved file metadata", () => {
  it.each([
    ["", 0],
    ["one", 1],
    ["one\n", 1],
    ["one\r\ntwo\r\n", 2],
    ["one\rtwo", 2],
  ])("counts lines for non-CodeMirror content %j", (content, lineCount) => {
    expect(readFileResponseFromContent(content, "saved")).toEqual({
      content,
      revision: "saved",
      line_count: lineCount,
      large: false,
      resolved_path: "",
      origin: "workspace",
      readonly: false,
      remapped: false,
    });
  });
  it("uses an existing line count without recomputing it", () => {
    expect(readFileResponseFromContent("text", "saved", 42).line_count).toBe(42);
  });
  it("preserves external/symlink metadata from the previous cache entry", () => {
    expect(
      readFileResponseFromContent("updated", "rev-2", 1, {
        resolved_path: "/main/local_only/notes.md",
        origin: "main_repository",
        readonly: false,
        remapped: true,
      }),
    ).toEqual({
      content: "updated",
      revision: "rev-2",
      line_count: 1,
      large: false,
      resolved_path: "/main/local_only/notes.md",
      origin: "main_repository",
      readonly: false,
      remapped: true,
    });
  });
});
