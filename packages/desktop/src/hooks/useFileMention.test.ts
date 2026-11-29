// @vitest-environment happy-dom
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { entries, search, cache } = vi.hoisted(() => ({
  /** What the mocked endpoint answers to the next query it fetches. */
  search: {
    skippedEntries: 0,
    invalidIgnoreRules: 0,
    error: null as Error | null,
    inFlight: false,
    /** The key the hook asked for last, and the one whose fetch still runs. */
    lastKey: null as string | null,
    pendingKey: null as string | null,
  },
  /** Outcomes by query key: a disabled query still hands back what it cached. */
  cache: new Map<string, { data: unknown; error: Error | null }>(),
  entries: [
    { path: "src", is_dir: true },
    { path: "src/components", is_dir: true },
    { path: "src/index.ts", is_dir: false },
    { path: "src/utils/helper.ts", is_dir: false },
    { path: "src/components/Button.tsx", is_dir: false },
    { path: "README.md", is_dir: false },
  ],
}));

const files = entries.map((e) => e.path);

function fetched(query: string, previous: unknown): { data: unknown; error: Error | null } {
  if (search.error) return { data: previous, error: search.error };
  const q = query.toLowerCase();
  const matched = entries.filter((e) => !q || e.path.toLowerCase().includes(q));
  const data = {
    files: matched.map((e) => ({ ...e, positions: [] })),
    skipped_entries: search.skippedEntries,
    invalid_ignore_rules: search.invalidIgnoreRules,
  };
  return { data, error: null };
}

// Stand in for the backend fuzzy-search endpoint, the way React Query serves
// it: a query fetches when its key changes (substring-filtering the entry set,
// or failing with `search.error`), and each key keeps its last outcome, data
// included after a failure. A disabled query hands that outcome back (nothing
// for a key never fetched, as with a missing project); a fetch left in flight
// (`search.inFlight`) shows it, with no new error, until another key settles.
vi.mock("@/api/generated", () => ({
  useFileSearch: (
    params: { query?: string | null },
    options?: { query?: { enabled?: boolean } },
  ) => {
    const key = JSON.stringify(params);
    const cached = cache.get(key) ?? { data: undefined, error: null };
    if (options?.query?.enabled === false) {
      return { ...cached, isFetching: false, isPlaceholderData: false };
    }
    if (key !== search.lastKey) {
      search.lastKey = key;
      search.pendingKey = search.inFlight ? key : null;
      if (!search.inFlight) cache.set(key, fetched(params.query ?? "", cached.data));
    }
    const outcome = cache.get(key) ?? cached;
    return { ...outcome, isFetching: search.pendingKey === key, isPlaceholderData: false };
  },
}));

import { useFileMention } from "./useFileMention";

const PARAMS = { projectId: 1, featureId: 2 };

type MentionHook = ReturnType<typeof useFileMention>;

// Type the result so we don't pull React types into the test signatures.
function open(result: { current: MentionHook }, text: string, cursor: number) {
  act(() => {
    result.current.handleChange(text, cursor);
  });
  // Flush the debounce so the query reaches the (mocked) backend.
  act(() => {
    vi.advanceTimersByTime(150);
  });
}

describe("useFileMention", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    search.skippedEntries = 0;
    search.invalidIgnoreRules = 0;
    search.error = null;
    search.inFlight = false;
    search.lastKey = null;
    search.pendingKey = null;
    cache.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes on what the search couldn't cover, only while open", () => {
    search.skippedEntries = 2;
    search.invalidIgnoreRules = 1;
    const { result } = renderHook(() => useFileMention(PARAMS));
    expect(result.current.gaps).toBeUndefined();
    open(result, "@src", 4);
    expect(result.current.gaps).toMatchObject({ skipped_entries: 2, invalid_ignore_rules: 1 });
    expect(result.current.error).toBeNull();

    // Closed, the query is disabled but still hands back its cached answer.
    act(() => result.current.close());
    expect(result.current.gaps).toBeUndefined();
  });

  it("surfaces a failed search instead of an empty menu", () => {
    search.error = new Error("network down");
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    expect(result.current.filteredItems).toEqual([]);
    expect(result.current.error).toBe("network down");
  });

  it("keeps a failure until the next request settles, and drops it on close", () => {
    search.error = new Error("network down");
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);

    search.error = null;
    search.inFlight = true;
    open(result, "@srcx", 5);
    expect(result.current.error).toBe("network down");

    search.inFlight = false;
    open(result, "@src", 4);
    expect(result.current.error).toBeNull();
    expect(result.current.filteredItems.length).toBeGreaterThan(0);

    search.error = new Error("network down");
    open(result, "@srcy", 5);
    expect(result.current.error).toBe("network down");
    // Closed, the disabled query still hands back its cached failure.
    act(() => result.current.close());
    expect(result.current.error).toBeNull();
  });

  it("offers nothing to insert while a failure shows, even over the query's cached files", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    open(result, "@srcx", 5);

    // `src` was answered while the folder was readable; asked again, it fails.
    search.error = new Error("network down");
    open(result, "@src", 4);

    expect(result.current.error).toBe("network down");
    expect(result.current.filteredItems).toEqual([]);
    expect(result.current.confirm("@src")).toBeNull();
    const enter = { key: "Enter", preventDefault: () => {} };
    expect(
      result.current.handleKeyDown(enter as React.KeyboardEvent<HTMLTextAreaElement>, "@src"),
    ).toBe(false);
  });

  it("shows a query's own cached answer at once instead of the last failure", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    const cachedItems = result.current.filteredItems;

    search.error = new Error("network down");
    open(result, "@srcx", 5);
    expect(result.current.error).toBe("network down");

    // Back to a query answered before: its refetch is in flight, but its
    // cached files are its own, not a placeholder.
    search.error = null;
    search.inFlight = true;
    open(result, "@src", 4);
    expect(result.current.error).toBeNull();
    expect(result.current.filteredItems).toEqual(cachedItems);
  });

  it("starts closed", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    expect(result.current.isOpen).toBe(false);
    expect(result.current.filteredItems).toEqual([]);
  });

  it("opens when @ is typed at start", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@", 1);
    expect(result.current.isOpen).toBe(true);
    expect(result.current.query).toBe("");
  });

  it("opens with query when @src is typed", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    expect(result.current.isOpen).toBe(true);
    expect(result.current.query).toBe("src");
    expect(result.current.filteredItems.length).toBeGreaterThan(0);
    expect(result.current.filteredItems.every((i) => i.path.toLowerCase().includes("src"))).toBe(
      true,
    );
  });

  it("lists files and directories from the backend results", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@", 1);
    expect(result.current.filteredItems.length).toBe(files.length);
  });

  it("renders directories with a trailing slash", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    const dirs = result.current.filteredItems.filter((i) => i.isDir);
    expect(dirs.length).toBeGreaterThan(0);
    expect(dirs.every((d) => d.path.endsWith("/"))).toBe(true);
  });

  it("closes on close()", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    act(() => {
      result.current.close();
    });
    expect(result.current.isOpen).toBe(false);
  });

  it("closes when text does not start with @", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@src", 4);
    act(() => {
      result.current.handleChange("hello", 5);
    });
    expect(result.current.isOpen).toBe(false);
  });

  it("closes when @ is not at start or after whitespace", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    act(() => {
      result.current.handleChange("foo@bar", 7);
    });
    expect(result.current.isOpen).toBe(false);
  });

  it("confirm inserts selected file path", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@README", 7);
    let confirmed: { newText: string; newCursorPos: number } | null = null;
    act(() => {
      confirmed = result.current.confirm("@README");
    });
    expect(confirmed).not.toBeNull();
    expect(confirmed!.newText).toContain("README.md");
    expect(result.current.isOpen).toBe(false);
  });

  it("confirm returns null when not open", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    const res = result.current.confirm("hello");
    expect(res).toBeNull();
  });

  it("handles ArrowDown navigation", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@", 1);
    const initial = result.current.selectedIndex;
    act(() => {
      result.current.handleKeyDown(
        { key: "ArrowDown", preventDefault: () => {} } as React.KeyboardEvent<HTMLTextAreaElement>,
        "@",
      );
    });
    expect(result.current.selectedIndex).toBe((initial + 1) % result.current.filteredItems.length);
  });

  it("handles ArrowUp navigation", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@", 1);
    act(() => {
      result.current.handleKeyDown(
        { key: "ArrowDown", preventDefault: () => {} } as React.KeyboardEvent<HTMLTextAreaElement>,
        "@",
      );
    });
    const afterDown = result.current.selectedIndex;
    act(() => {
      result.current.handleKeyDown(
        { key: "ArrowUp", preventDefault: () => {} } as React.KeyboardEvent<HTMLTextAreaElement>,
        "@",
      );
    });
    expect(result.current.selectedIndex).toBe(
      (afterDown - 1 + result.current.filteredItems.length) % result.current.filteredItems.length,
    );
  });

  it("handles Escape to close", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    open(result, "@", 1);
    act(() => {
      result.current.handleKeyDown(
        { key: "Escape", preventDefault: () => {} } as React.KeyboardEvent<HTMLTextAreaElement>,
        "@",
      );
    });
    expect(result.current.isOpen).toBe(false);
  });

  it("returns false from handleKeyDown when not open", () => {
    const { result } = renderHook(() => useFileMention(PARAMS));
    const res = result.current.handleKeyDown(
      { key: "ArrowDown", preventDefault: () => {} } as React.KeyboardEvent<HTMLTextAreaElement>,
      "",
    );
    expect(res).toBe(false);
  });

  it("yields no items when project scope is missing", () => {
    const { result } = renderHook(() =>
      useFileMention({ projectId: undefined, featureId: undefined }),
    );
    open(result, "@", 1);
    expect(result.current.filteredItems).toEqual([]);
  });
});
