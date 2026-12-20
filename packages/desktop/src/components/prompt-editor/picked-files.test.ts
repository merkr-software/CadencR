import { describe, expect, it } from "vitest";
import { rememberPickedFile, withPickedFiles } from "./picked-files";
import { parsePromptReferences } from "./prompt-syntax";

const read = (text: string) =>
  withPickedFiles(text, parsePromptReferences(text)).map(({ raw, start }) => [raw, start]);

describe("picked files", () => {
  it("reads back a picked file the grammar does not take for one", () => {
    expect(read("run @scripts/run now")).toEqual([]);
    rememberPickedFile({ kind: "file", path: "scripts/run", isDir: false });
    expect(read("run @scripts/run now, then @src/a.ts")).toEqual([
      ["@scripts/run", 4],
      ["@src/a.ts", 27],
    ]);
  });

  it("takes it as a whole word only", () => {
    rememberPickedFile({ kind: "file", path: "scripts/run", isDir: false });
    expect(read("x@scripts/run @scripts/runner")).toEqual([]);
    expect(read("(see) @scripts/run, @scripts/run")).toEqual([
      ["@scripts/run", 6],
      ["@scripts/run", 20],
    ]);
  });
});
