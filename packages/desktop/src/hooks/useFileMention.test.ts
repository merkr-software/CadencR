// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileSearchParams } from "@/api/generated";

interface SearchState {
  data?: unknown;
  error: Error | null;
  isFetching: boolean;
  isPlaceholderData: boolean;
}

const search = vi.hoisted(() => ({
  state: {} as SearchState,
  asked: [] as { query: string | null | undefined; enabled: boolean }[],
}));

vi.mock("@/api/generated", () => ({
  useFileSearch: (params: FileSearchParams, options: { query: { enabled: boolean } }) => {
    search.asked.push({ query: params.query, enabled: options.query.enabled });
    return search.state;
  },
}));

import { namesFile, useFileMention } from "./useFileMention";

const IDLE = { error: null, isFetching: false, isPlaceholderData: false };

function answered(...paths: string[]): SearchState {
  return {
    ...IDLE,
    data: {
      files: paths.map((path) => ({ path, is_dir: !path.includes("."), positions: [0] })),
      skipped_entries: 2,
      invalid_ignore_rules: 1,
    },
  };
}

function mount(query: string | null, projectId: number | undefined = 1) {
  return renderHook(
    (props: { query: string | null; urgent: boolean }) =>
      useFileMention({ projectId, featureId: 2, ...props }),
    { initialProps: { query, urgent: false } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  search.state = { ...IDLE, data: undefined };
  search.asked = [];
});
afterEach(() => vi.useRealTimers());

describe("useFileMention", () => {
  it("is closed without a query or a project", () => {
    search.state = answered("src/app.ts");
    expect(mount(null).result.current).toMatchObject({ isOpen: false, items: [], gaps: undefined });
    const noProject = renderHook(() =>
      useFileMention({ projectId: undefined, featureId: undefined, query: "a", urgent: false }),
    );
    expect(noProject.result.current).toMatchObject({ isOpen: false, items: [] });
    expect(search.asked.every(({ enabled }) => !enabled)).toBe(true);
  });

  it("lists files and folders, a folder with its slash, and what the search missed", () => {
    search.state = answered("src", "src/index.ts");
    const { items, phase, gaps } = mount("src").result.current;
    expect(phase).toBe("ready");
    expect(items).toEqual([
      { path: "src/", isDir: true, positions: [0] },
      { path: "src/index.ts", isDir: false, positions: [0] },
    ]);
    expect(gaps).toMatchObject({ skipped_entries: 2, invalid_ignore_rules: 1 });
  });

  it("is pending from the keystroke until that query is answered", () => {
    search.state = answered("src/format.ts");
    const { result, rerender } = mount("fo");
    expect(result.current.phase).toBe("ready");

    rerender({ query: "foot", urgent: false });
    expect(result.current.phase).toBe("pending");
    search.state = { ...search.state, isFetching: true, isPlaceholderData: true };
    act(() => vi.advanceTimersByTime(150));
    expect(search.asked.at(-1)?.query).toBe("foot");
    expect(result.current.phase).toBe("pending");

    search.state = answered("src/Footer.tsx");
    rerender({ query: "foot", urgent: false });
    expect(result.current.phase).toBe("ready");
  });

  it("does not let the debounce run when someone waits", () => {
    const { rerender } = mount("fo");
    rerender({ query: "foot", urgent: true });
    act(() => vi.advanceTimersByTime(0));
    expect(search.asked.at(-1)?.query).toBe("foot");
  });

  it("shows a query's own cached answer as ready even while it refetches", () => {
    search.state = { ...answered("src/app.ts"), isFetching: true };
    expect(mount("app").result.current.phase).toBe("ready");
  });

  it("offers nothing under a failure, even over files it found before", () => {
    search.state = { ...answered("src/app.ts"), error: new Error("network down") };
    expect(mount("app").result.current).toMatchObject({
      phase: "failed",
      error: "network down",
      items: [],
    });
  });

  it("keeps a failure until the next request settles, and drops it on close", () => {
    search.state = { ...IDLE, error: new Error("network down") };
    const { result, rerender } = mount("app");
    expect(result.current.error).toBe("network down");

    search.state = { ...IDLE, isFetching: true };
    rerender({ query: "app", urgent: false });
    expect(result.current).toMatchObject({ error: "network down", phase: "pending" });

    rerender({ query: null, urgent: false });
    expect(result.current.error).toBeNull();
  });
});

describe("namesFile", () => {
  it.each([
    ["src/components/Footer.tsx", "foot"],
    ["src/components/Footer.tsx", "comp/foot"],
    ["src/PromptEditor.tsx", "pe"],
    ["src/PromptEditor.tsx", "prmpt"],
    ["src/components/", "components"],
    [".env", ".env"],
    ["anything.ts", ""],
    ["src/stores/ws-session-store.ts", "wssessionstore"],
    ["src/stores/ws-session-store.ts", "stores/wssession"],
    ["electron.vite.config.ts", "electronviteconfig"],
    ["src/server/main.rs", "srvmain"],
    ["src/foo/FooComponent.tsx", "foocomp"],
  ])("finds %s in @%s", (path, query) => {
    expect(namesFile(path, query)).toBe(true);
  });

  it.each([
    ["src/new-onboarding/body.ts", "nobody"],
    ["packages/shared/types/hot-nodes.ts", "someone"],
    ["src/Footer.tsx", "button"],
    ["src/stores/ws-session-store.ts", "wsessions"],
    ["src/server/main.rs", "mainsrv"],
  ])("does not take %s for @%s", (path, query) => {
    expect(namesFile(path, query)).toBe(false);
  });
});
