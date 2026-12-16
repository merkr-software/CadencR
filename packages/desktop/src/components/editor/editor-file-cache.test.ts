import { describe, expect, it } from "vitest";
import { readFileResponseFromContent, type ReadFileAccessMetadata } from "./editor-file-cache";

const WORKSPACE_META: ReadFileAccessMetadata = {
  resolved_path: "/repo/file.ts",
  origin: "workspace",
  readonly: false,
  remapped: false,
};

describe("saved file metadata", () => {
  it.each([
    ["", 0],
    ["one", 1],
    ["one\n", 1],
    ["one\r\ntwo\r\n", 2],
    ["one\rtwo", 2],
  ])("counts lines for non-CodeMirror content %j", (content, lineCount) => {
    expect(readFileResponseFromContent(content, "saved", undefined, WORKSPACE_META)).toEqual({
      content,
      revision: "saved",
      line_count: lineCount,
      large: false,
      ...WORKSPACE_META,
    });
  });

  it("uses an existing line count without recomputing it", () => {
    expect(readFileResponseFromContent("text", "saved", 42, WORKSPACE_META)?.line_count).toBe(42);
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

  it("returns undefined instead of fabricating workspace metadata when cache metadata is missing", () => {
    expect(readFileResponseFromContent("updated", "rev-2", 1, undefined)).toBeUndefined();
    expect(
      readFileResponseFromContent("updated", "rev-2", 1, {
        resolved_path: "",
        origin: "external",
        readonly: false,
        remapped: false,
      }),
    ).toBeUndefined();
  });
});
