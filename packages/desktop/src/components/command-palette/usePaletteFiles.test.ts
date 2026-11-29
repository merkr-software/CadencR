// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { retryUnlessSearchRootUnreadable } from "@/lib/api-errors";

const search = vi.hoisted(() => ({
  result: {} as { data?: unknown; error?: unknown; isFetching?: boolean },
  options: undefined as unknown,
}));

vi.mock("@/api/generated", () => ({
  useFileSearch: (_params: unknown, options: unknown) => {
    search.options = options;
    return { isFetching: false, error: null, ...search.result };
  },
}));
vi.mock("@/hooks/useDebouncedValue", () => ({
  useDebouncedValue: <T>(value: T): T => value,
}));

import { usePaletteFiles } from "./usePaletteData";

const OPTIONS = { enabled: true, projectId: 1, featureId: 2, limit: 10 };

function answer(skipped: number, invalidIgnoreRules: number) {
  return {
    files: [{ path: "src/app.ts", positions: [], is_dir: false }],
    skipped_entries: skipped,
    invalid_ignore_rules: invalidIgnoreRules,
  };
}

describe("usePaletteFiles", () => {
  it("leads the files with a note per thing the search couldn't cover", () => {
    search.result = { data: answer(3, 1) };
    const { result } = renderHook(() => usePaletteFiles("app", OPTIONS));

    expect(result.current.items).toHaveLength(1);
    expect(result.current.notes?.map((note) => note.text)).toEqual([
      "3 items couldn't be read, so results may be incomplete.",
      "1 invalid pattern in an ignore file was skipped, so some ignored files may appear.",
    ]);
  });

  it("adds no notes when the search covered everything", () => {
    search.result = { data: answer(0, 0) };
    const { result } = renderHook(() => usePaletteFiles("app", OPTIONS));

    expect(result.current.notes).toBeUndefined();
  });

  it("drops the notes and the rows a failed query kept from before", () => {
    search.result = { data: answer(3, 1), error: new Error("network down") };
    const { result } = renderHook(() => usePaletteFiles("app", OPTIONS));

    expect(result.current.error).toBe("network down");
    expect(result.current.items).toEqual([]);
    expect(result.current.notes).toBeUndefined();
  });

  it("does not ask again for a folder it can't read", () => {
    search.result = { data: answer(0, 0) };
    renderHook(() => usePaletteFiles("app", OPTIONS));

    expect(search.options).toMatchObject({ query: { retry: retryUnlessSearchRootUnreadable } });
  });
});
