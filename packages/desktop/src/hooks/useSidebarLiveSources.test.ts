// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSidebarLiveSources } from "./useSidebarLiveSources";
import { useTerminalStore } from "./useTerminalState";
import { useSessionStatusStore } from "@/stores/session-status-store";
import {
  SIDEBAR_LIVE_POLL_MS,
  SIDEBAR_REST_POLL_MS,
  sidebarPollInterval,
} from "@/lib/sidebar-queries";

describe("sidebar badge polling", () => {
  beforeEach(() => {
    useTerminalStore.setState({ features: {} });
    useSessionStatusStore.setState({ bySession: {} });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("slows down only when nothing can raise a badge", () => {
    expect(sidebarPollInterval(false, false)).toBe(SIDEBAR_REST_POLL_MS);
    expect(sidebarPollInterval(true, false)).toBe(SIDEBAR_LIVE_POLL_MS);
    expect(sidebarPollInterval(false, true)).toBe(SIDEBAR_LIVE_POLL_MS);
  });

  it("is at rest with no busy agent and no open terminal", () => {
    const { result } = renderHook(() => useSidebarLiveSources());
    expect(result.current).toBe(false);
  });

  it("is live while an agent works or waits", () => {
    const { result } = renderHook(() => useSidebarLiveSources());
    for (const status of ["agent", "question"] as const) {
      act(() => {
        useSessionStatusStore.setState({
          bySession: { 7: { status, kind: null, featureId: 3, seq: 1 } },
        });
      });
      expect(result.current).toBe(true);
    }
  });

  it("stays live one more poll after the last agent stops", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSidebarLiveSources());
    act(() => {
      useSessionStatusStore.setState({
        bySession: { 7: { status: "agent", kind: null, featureId: 3, seq: 1 } },
      });
    });
    act(() => {
      useSessionStatusStore.setState({
        bySession: { 7: { status: "idle", kind: null, featureId: 3, seq: 2 } },
      });
    });
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_LIVE_POLL_MS);
    });
    // A server the turn started at its end still shows within a live poll.
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_LIVE_POLL_MS);
    });
    expect(result.current).toBe(false);
  });

  it("is live while this window has a terminal open", () => {
    const { result } = renderHook(() => useSidebarLiveSources());
    act(() => {
      useTerminalStore.getState().addPane(4);
    });
    expect(result.current).toBe(true);
  });
});
