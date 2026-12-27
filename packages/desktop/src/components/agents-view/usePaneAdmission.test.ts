// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePaneAdmission } from "./usePaneAdmission";

const FRAME_MS = 17;
const IDLE_MS = 600;
const all = new Set([1, 2, 3, 4, 5]);

function admission() {
  const { result, unmount } = renderHook(() => usePaneAdmission());
  return {
    unmount,
    held: () => result.current.held,
    want: (inView: number[], around: number[] = [], keep: ReadonlySet<number> = all) =>
      act(() => result.current.want({ inView, around, keep })),
    pass: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
  };
}

describe("usePaneAdmission", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("gives the panes in view their conversation one a frame, then those around", () => {
    const { held, want, pass } = admission();
    want([1, 2], [3]);
    expect(held()).toEqual([]);
    pass(FRAME_MS);
    expect(held()).toEqual([1]);
    pass(FRAME_MS);
    expect(held()).toEqual([1, 2]);
    pass(IDLE_MS);
    expect(held()).toEqual([1, 2, 3]);
  });

  it("serves a pane that comes into view before those that wait for a free moment", () => {
    const { held, want, pass } = admission();
    want([], [4]);
    want([5], [4]);
    pass(FRAME_MS);
    expect(held()).toEqual([5]);
  });

  it("forgets a pane scrolled past before its turn, and lets go of the far ones", () => {
    const { held, want, pass } = admission();
    want([1, 2]);
    pass(FRAME_MS);
    want([3], [], new Set([3]));
    expect(held()).toEqual([]);
    pass(FRAME_MS * 3);
    expect(held()).toEqual([3]);
  });

  it("stops with the page", () => {
    const { want, unmount } = admission();
    want([1], [2]);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
