// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingUpdate, SettingWrite } from "@/hooks/setting-persistence";
import {
  parseSeasonMode,
  SEASON_MODE_SETTING_KEY,
  useSeasonMode,
  useSeasonModeToggle,
} from "./season-setting";

const mocks = vi.hoisted(() => ({
  setValue: vi.fn<(next: SettingWrite) => Promise<boolean>>(async () => true),
  useSetting: vi.fn(),
  useSettingWriter: vi.fn(),
}));

vi.mock("@/hooks/useSetting", () => ({
  useSetting: mocks.useSetting,
  useSettingWriter: mocks.useSettingWriter,
}));

function confirmed(value: string | null, flags: { isLoading?: boolean; isSaving?: boolean } = {}) {
  mocks.useSetting.mockReturnValue({
    value,
    setValue: mocks.setValue,
    isLoading: flags.isLoading ?? false,
    isFetched: true,
    isSaving: flags.isSaving ?? false,
  });
}

describe("parseSeasonMode", () => {
  it('treats only the literal "true" as enabled', () => {
    expect(parseSeasonMode("true")).toBe(true);
    expect(parseSeasonMode("false")).toBe(false);
    expect(parseSeasonMode(null)).toBe(false);
    expect(parseSeasonMode("1")).toBe(false);
    expect(parseSeasonMode("")).toBe(false);
  });
});

describe("useSeasonModeToggle", () => {
  it("flips the confirmed value through the writer, without reading the setting", () => {
    mocks.useSettingWriter.mockReturnValue({ setValue: mocks.setValue, isSaving: false });
    mocks.useSetting.mockClear();
    const { result } = renderHook(() => useSeasonModeToggle());
    act(() => result.current());
    expect(mocks.useSettingWriter).toHaveBeenCalledWith(SEASON_MODE_SETTING_KEY);
    expect(mocks.useSetting).not.toHaveBeenCalled();
    const flip = mocks.setValue.mock.calls.at(-1)?.[0] as SettingUpdate;
    expect(flip("true")).toBe("false");
    expect(flip(null)).toBe("true");
  });
});

describe("useSeasonMode", () => {
  beforeEach(() => {
    mocks.setValue.mockClear();
    confirmed(null);
  });

  it("reads the season_mode workspace setting", () => {
    renderHook(() => useSeasonMode());
    expect(mocks.useSetting).toHaveBeenCalledWith(SEASON_MODE_SETTING_KEY);
  });

  it("is disabled when the setting is unset", () => {
    const { result } = renderHook(() => useSeasonMode());
    expect(result.current.enabled).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('follows a confirmed "true"', () => {
    confirmed("true");
    const { result } = renderHook(() => useSeasonMode());
    expect(result.current.enabled).toBe(true);
  });

  it("writes the new value as text and never claims it before the backend does", () => {
    const { result } = renderHook(() => useSeasonMode());
    act(() => result.current.setEnabled(true));
    expect(mocks.setValue).toHaveBeenLastCalledWith("true");
    expect(result.current.enabled).toBe(false);
    act(() => result.current.setEnabled(false));
    expect(mocks.setValue).toHaveBeenLastCalledWith("false");
  });

  it("toggles from the confirmed value, not from what was last clicked", () => {
    const { result } = renderHook(() => useSeasonMode());
    act(() => result.current.toggle());
    const flip = mocks.setValue.mock.calls[0][0] as SettingUpdate;
    expect(flip(null)).toBe("true");
    expect(flip(undefined)).toBe("true");
    expect(flip("false")).toBe("true");
    expect(flip("true")).toBe("false");
  });

  it("reports a write in flight", () => {
    confirmed("false", { isSaving: true });
    const { result } = renderHook(() => useSeasonMode());
    expect(result.current.isSaving).toBe(true);
  });

  it("returns a stable object while nothing changes", () => {
    const { result, rerender } = renderHook(() => useSeasonMode());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
