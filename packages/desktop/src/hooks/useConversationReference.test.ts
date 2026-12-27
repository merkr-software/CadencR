// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListConversationReferencesParams } from "@/api/generated";

const search = vi.hoisted(() => ({
  answer: (_query: string): unknown[] => [],
  asked: [] as string[],
}));

vi.mock("@/api/generated", () => ({
  useListConversationReferences: (params: ListConversationReferencesParams) => {
    search.asked.push(params.query ?? "");
    return {
      data: search.answer(params.query ?? ""),
      isError: false,
      isFetching: false,
      isPlaceholderData: false,
      error: null,
    };
  },
}));

import { useConversationReference } from "./useConversationReference";

function mount(query: string, overrides: { enabled?: boolean; explain?: boolean } = {}) {
  return renderHook(
    ({ query, id }: { query: string; id: string }) =>
      useConversationReference({
        currentFeatureId: 2,
        enabled: true,
        trigger: { id, query },
        urgent: false,
        explain: false,
        ...overrides,
      }),
    { initialProps: { query, id: "1:0" } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  search.asked = [];
  search.answer = (query) =>
    "fix flaky tests".includes(query) ? [{ feature_id: 1, feature_title: "Fix flaky tests" }] : [];
});
afterEach(() => vi.useRealTimers());

describe("useConversationReference", () => {
  it("asks the same thing with and without the space being typed", () => {
    const { result, rerender } = mount("fix");
    rerender({ query: "fix ", id: "1:0" });
    expect(result.current).toMatchObject({ isOpen: true, phase: "ready" });
    expect(new Set(search.asked)).toEqual(new Set(["fix"]));
  });

  it("stops asking once a query found nothing, until it is taken back or another starts", () => {
    const { result, rerender } = mount("zzz");
    expect(result.current).toMatchObject({ isOpen: true, phase: "ready", items: [] });
    rerender({ query: "zzz and more", id: "1:0" });
    act(() => vi.advanceTimersByTime(200));
    expect(result.current.isOpen).toBe(false);
    expect(search.asked).not.toContain("zzz and more");

    rerender({ query: "fix", id: "1:0" });
    act(() => vi.advanceTimersByTime(200));
    expect(result.current.items).toHaveLength(1);
  });

  it("shows an empty sentence only to whoever waited for it", () => {
    expect(mount("zzz then").result.current.isOpen).toBe(false);
    expect(mount("zzz then", { explain: true }).result.current.isOpen).toBe(true);
  });

  it("says the MCP is off under one word, and lets a sentence go", () => {
    expect(mount("fix", { enabled: false }).result.current).toMatchObject({
      isOpen: true,
      phase: "failed",
      items: [],
      error: null,
    });
    expect(mount("fix this", { enabled: false }).result.current.isOpen).toBe(false);
  });
});
