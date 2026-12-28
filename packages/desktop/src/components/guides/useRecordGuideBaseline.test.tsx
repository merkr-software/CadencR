import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { SettingWrite } from "@/hooks/setting-persistence";
import { INSTALLED_VERSION_KEY, noveltiesSince } from "@/lib/guides/guide-novelty";
import type { AppLaunch } from "@/lib/app-launch";
import { APP_VERSION } from "@/lib/app-version";
import { PENDING_BASELINE_KEY, useRecordGuideBaseline } from "./useRecordGuideBaseline";

const mocks = vi.hoisted(() => ({
  desktop: true,
  setting: { value: null as string | null, isFetched: true, error: null as unknown },
  enabled: [] as boolean[],
  write: vi.fn(async (_next: SettingWrite, _options?: object) => true),
}));

vi.mock("@/lib/desktop-bridge", () => ({ isDesktopShell: () => mocks.desktop }));
vi.mock("@/hooks/useSetting", () => ({
  useSetting: (_key: string, options: { enabled: boolean }) => {
    mocks.enabled.push(options.enabled);
    const setting = options.enabled ? mocks.setting : { value: null, isFetched: false };
    return { ...setting, setValue: mocks.write };
  },
}));

function written(launch: AppLaunch, confirmed: string | null = null): string | null {
  renderHook(() => useRecordGuideBaseline(launch));
  const [next, options] = mocks.write.mock.calls[0];
  expect(options).toEqual({ compareAndSwap: true });
  if (typeof next !== "function") throw new Error("expected an updater");
  return next(confirmed);
}

beforeEach(() => {
  localStorage.clear();
  mocks.desktop = true;
  mocks.setting = { value: null, isFetched: true, error: null };
  mocks.enabled = [];
  mocks.write.mockClear();
});

describe("useRecordGuideBaseline", () => {
  it.each<[AppLaunch, string]>([
    [{ kind: "first" }, "0.0.0"],
    [{ kind: "updated", previousVersion: "0.17.3" }, "0.17.3"],
    [{ kind: "same" }, APP_VERSION],
  ])("records where the user started: %o", (launch, baseline) => {
    expect(written(launch)).toBe(baseline);
  });

  it("remembers what a newcomer installed, so later updates bring novelties", () => {
    written({ kind: "updated", previousVersion: "0.17.3" });
    expect(localStorage.getItem(INSTALLED_VERSION_KEY)).toBeNull();
    expect(noveltiesSince("0.17.3")).toBe("0.17.3");
    expect(noveltiesSince("0.0.0")).toBeNull();

    renderHook(() => useRecordGuideBaseline({ kind: "first" }));
    expect(noveltiesSince("0.0.0")).toBe(APP_VERSION);
  });

  it("still knows it at the next launch when it could not be saved", () => {
    const failed = { value: null, isFetched: true, error: new Error("nope") };
    mocks.setting = failed;
    renderHook(() => useRecordGuideBaseline({ kind: "updated", previousVersion: "0.17.3" }));
    expect(mocks.write).not.toHaveBeenCalled();

    mocks.setting = { value: null, isFetched: true, error: null };
    expect(written({ kind: "same" })).toBe("0.17.3");

    mocks.setting = { value: "0.17.3", isFetched: true, error: null };
    renderHook(() => useRecordGuideBaseline({ kind: "same" }));
    expect(localStorage.getItem(PENDING_BASELINE_KEY)).toBeNull();
  });

  it("never overwrites a value written meanwhile", () => {
    expect(written({ kind: "first" }, "0.17.0")).toBeNull();
  });

  it.each([
    ["already set", { value: "0.17.0", isFetched: true, error: null }],
    ["not read yet", { value: null, isFetched: false, error: null }],
    ["unreadable", { value: null, isFetched: true, error: new Error("nope") }],
  ])("writes nothing when the setting is %s", (_name, setting) => {
    mocks.setting = setting;
    renderHook(() => useRecordGuideBaseline({ kind: "first" }));
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("reads and writes nothing outside the desktop app", () => {
    mocks.desktop = false;
    renderHook(() => useRecordGuideBaseline({ kind: "first" }));
    expect(mocks.enabled).toEqual([false]);
    expect(mocks.write).not.toHaveBeenCalled();
  });
});
