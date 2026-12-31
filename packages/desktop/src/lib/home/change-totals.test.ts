import { describe, expect, it } from "vitest";
import type { ChangedFile } from "@/api/generated";
import { changeTotals } from "./change-totals";

const file = (over: Partial<ChangedFile>): ChangedFile => ({
  file: "a.ts",
  status: "M",
  additions: 0,
  deletions: 0,
  ...over,
});

describe("changeTotals", () => {
  it("adds the files up", () => {
    expect(
      changeTotals([file({ additions: 3, deletions: 1 }), file({ additions: 4, deletions: 9 })]),
    ).toEqual({ files: 2, additions: 7, deletions: 10, partial: false });
  });

  it("counts the files of a folded folder, whose lines are unknown", () => {
    const folder = file({ file: "data/", folded_files: 812, line_count_unavailable: true });
    expect(changeTotals([file({ additions: 5 }), folder])).toEqual({
      files: 813,
      additions: 5,
      deletions: 0,
      partial: true,
    });
  });

  it("is empty for no file", () => {
    expect(changeTotals([])).toEqual({ files: 0, additions: 0, deletions: 0, partial: false });
  });
});
