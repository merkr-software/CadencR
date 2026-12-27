import { describe, it, expect } from "vitest";
import { changedFilesErrorMessage } from "./useDiffData";

describe("changedFilesErrorMessage", () => {
  it("retains the actual changed-file query failure", () => {
    expect(changedFilesErrorMessage(true, new Error("git status exploded"))).toBe(
      "git status exploded",
    );
  });

  it("does not synthesize an error for a successful empty list", () => {
    expect(changedFilesErrorMessage(false, undefined)).toBeNull();
  });
});
