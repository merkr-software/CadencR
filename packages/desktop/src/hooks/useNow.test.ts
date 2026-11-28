// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@/test-utils";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { msUntilNextTick, useNow } from "./useNow";

describe("msUntilNextTick", () => {
  it("waits for the anchor's own next whole second, not the wall clock's", () => {
    expect(msUntilNextTick(10_250, 9_000, 1_000)).toBe(755);
    expect(msUntilNextTick(10_250, 9_600, 1_000)).toBe(355);
  });

  it("waits a full interval on a boundary and handles an anchor in the future", () => {
    expect(msUntilNextTick(10_000, 9_000, 1_000)).toBe(1_005);
    expect(msUntilNextTick(10_000, 10_400, 1_000)).toBe(405);
  });
});

describe("useNow", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-31T10:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stands down while its pooled workspace is hidden and catches up on return", () => {
    const activity = createWorkspaceActivity(true);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(WorkspaceActivityProvider, { value: activity }, children);
    const anchorMs = Date.now();
    const { result } = renderHook(() => useNow(true, 1_000, anchorMs), { wrapper });
    const start = result.current;

    act(() => {
      vi.advanceTimersByTime(1_010);
    });
    expect(result.current).toBeGreaterThan(start);
    const beforeHide = result.current;

    act(() => {
      activity.set(false);
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toBe(beforeHide);

    act(() => {
      activity.set(true);
    });
    expect(result.current).toBeGreaterThanOrEqual(beforeHide + 10_000);
  });
});
