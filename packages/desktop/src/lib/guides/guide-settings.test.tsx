import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { SettingWrite } from "@/hooks/setting-persistence";
import { useGuideStore } from "@/stores/guide-store";
import { GUIDES_BASELINE_KEY, useGuidePreferences } from "./guide-settings";

interface FakeSetting {
  value: string | null;
  isFetched: boolean;
  error?: unknown;
}

const settings = vi.hoisted(() => ({
  values: new Map<string, FakeSetting>(),
  write: vi.fn(async (_key: string, _next: SettingWrite, _options?: object) => true),
}));

vi.mock("@/hooks/useSetting", () => ({
  useSetting: (key: string) => ({
    ...(settings.values.get(key) ?? { value: null, isFetched: true }),
    isSaving: false,
    setValue: (next: SettingWrite, options?: object) => settings.write(key, next, options),
  }),
}));

beforeEach(() => {
  settings.values.clear();
  settings.write.mockClear();
  useGuideStore.setState({ over: new Set() });
});

describe("useGuidePreferences", () => {
  it("is on until turned off, with nothing seen", () => {
    const { result } = renderHook(() => useGuidePreferences());
    expect(result.current).toMatchObject({ enabled: true, baseline: null, isReady: true });
    expect(result.current.seen.size).toBe(0);
    void result.current.setEnabled(false);
    expect(settings.write).toHaveBeenCalledWith("guides_enabled", "false", undefined);
  });

  it("is not ready while a read is pending or failed", () => {
    settings.values.set(GUIDES_BASELINE_KEY, { value: null, isFetched: false });
    expect(renderHook(() => useGuidePreferences()).result.current).toMatchObject({
      isReady: false,
      hasFailed: false,
    });
    settings.values.set(GUIDES_BASELINE_KEY, { value: null, isFetched: true, error: new Error() });
    expect(renderHook(() => useGuidePreferences()).result.current).toMatchObject({
      isReady: false,
      hasFailed: true,
    });
  });

  it("adds a guide to the confirmed list once", () => {
    const { result } = renderHook(() => useGuidePreferences());
    result.current.markSeen("worktrees");
    const [key, add, options] = settings.write.mock.calls[0];
    expect([key, options]).toEqual(["guides_seen", { compareAndSwap: true }]);
    if (typeof add !== "function") throw new Error("expected an updater");
    expect(add('["other"]')).toBe('["other","worktrees"]');
    expect(add('["worktrees"]')).toBeNull();
    expect(add("not json")).toBe('["worktrees"]');
    // Unread, the list may hold others: it is left alone, and this one stays closed.
    expect(add(undefined)).toBeNull();
    expect(useGuideStore.getState().over).toEqual(new Set(["worktrees"]));
  });
});
