import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarContext } from "@/components/SidebarContext";
import {
  clearDesktopBridgeOverrideForTests,
  desktopBridge,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";

const showBrowserError = vi.hoisted(() => vi.fn());
const useListFeatureActivityMock = vi.hoisted(() =>
  vi.fn((_params?: unknown, _options?: unknown) => ({ data: [], error: null })),
);

vi.mock("@/api/generated", () => ({
  useListFeatureActivity: useListFeatureActivityMock,
}));
vi.mock("@/components/browser/browser-errors", () => ({ showBrowserError }));

const { useBrowserActivityBridge, useFeatureActivityCounts } =
  await import("./useFeatureActivityCounts");

afterEach(() => {
  clearDesktopBridgeOverrideForTests();
  showBrowserError.mockReset();
  useListFeatureActivityMock.mockClear();
});

describe("useBrowserActivityBridge", () => {
  it("does not call or subscribe to the native browser outside Electron", async () => {
    const calls = {
      listBrowserTabCountsByScope: vi.fn(),
      listBrowserDownloadCountsByScope: vi.fn(),
      onBrowserTabCounts: vi.fn(),
      onBrowserDownloadCounts: vi.fn(),
    };
    setDesktopBridgeOverrideForTests({ isElectron: false, ...calls });
    const { unmount } = renderHook(() => useBrowserActivityBridge());
    await act(async () => undefined);
    unmount();
    for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
    expect(showBrowserError).not.toHaveBeenCalled();
  });

  it("still reports real desktop download failures", async () => {
    const error = new Error("download IPC failed");
    setDesktopBridgeOverrideForTests({
      isElectron: true,
      listBrowserTabCountsByScope: vi.fn(async () => ({})),
      listBrowserDownloadCountsByScope: vi.fn(async () => {
        throw error;
      }),
    });
    const { unmount } = renderHook(() => useBrowserActivityBridge());
    await waitFor(() =>
      expect(showBrowserError).toHaveBeenCalledWith(
        error,
        "Failed to load browser download counts",
      ),
    );
    unmount();
  });

  it("does not surface a stale hydration error after a live download count", async () => {
    const initial = deferred<Record<number, number>>();
    let listener: ((counts: Record<number, number>) => void) | null = null;
    setDesktopBridgeOverrideForTests({
      ...desktopBridge,
      isElectron: true,
      listBrowserTabCountsByScope: vi.fn(async () => ({})),
      onBrowserTabCounts: vi.fn(() => () => undefined),
      listBrowserDownloadCountsByScope: vi.fn(() => initial.promise),
      onBrowserDownloadCounts: vi.fn((callback) => {
        listener = callback;
        return () => undefined;
      }),
    });
    renderHook(() => useBrowserActivityBridge());
    await waitFor(() => expect(listener).not.toBeNull());

    act(() => listener?.({ 4: 1 }));
    await act(async () => initial.reject(new Error("stale download hydration failed")));

    expect(showBrowserError).not.toHaveBeenCalled();
  });
});

describe("useFeatureActivityCounts sidebar visibility gating", () => {
  it("disables activity polling while the sidebar is collapsed and enables it when visible", () => {
    let collapsed = true;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SidebarContext.Provider value={{ collapsed, setCollapsed: vi.fn() }}>
        {children}
      </SidebarContext.Provider>
    );

    const { rerender } = renderHook(() => useFeatureActivityCounts(7), { wrapper });
    expect(useListFeatureActivityMock).toHaveBeenLastCalledWith(
      { project_id: 7, include_archived: true },
      expect.objectContaining({
        query: expect.objectContaining({ enabled: false }),
      }),
    );

    collapsed = false;
    rerender();
    expect(useListFeatureActivityMock).toHaveBeenLastCalledWith(
      { project_id: 7, include_archived: true },
      expect.objectContaining({
        query: expect.objectContaining({ enabled: true }),
      }),
    );
  });
});

function deferred<T>(): {
  promise: Promise<T>;
  reject: (error: unknown) => void;
} {
  let rejectPromise = (_error: unknown): void => undefined;
  const promise = new Promise<T>((_resolve, reject) => {
    rejectPromise = reject;
  });
  return { promise, reject: rejectPromise };
}
