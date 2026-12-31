// @vitest-environment happy-dom
import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { toast } from "@/lib/toast";
import type { FeatureSetting } from "@/api/generated";
import { noteFeatureDeleted } from "@/lib/saved-feature";
import { resetPromptDraftMemoryForTest, usePromptDraft } from "./usePromptDraft";

interface PendingSave {
  resolve: () => void;
  reject: (error: unknown) => void;
}
/** Each save, settled by the test: the backend's answer. */
const saves: PendingSave[] = [];
const mockSetFeatureSettingMutate = vi.fn(
  (_variables: SetFeatureSettingVariables) =>
    new Promise<void>((resolve, reject) => {
      saves.push({ resolve, reject });
    }),
);
const mockFeatureSettingsData = vi.fn(
  (): Array<{ key: string; value: string }> | undefined => undefined,
);
const mockFeatureSettingsIsError = vi.fn((): boolean => false);
const mockFeatureSettingsError = vi.fn((): Error | null => null);
const mockSetQueryData = vi.fn();

interface SetFeatureSettingVariables {
  id: number;
  data: { key: string; value: string };
}

vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn() },
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ setQueryData: mockSetQueryData }),
}));

vi.mock("../api/generated", () => ({
  getGetFeatureSettingsQueryKey: (id?: number) => [`/api/features/${id}/settings`],
  useSetFeatureSetting: vi.fn(() => ({ mutateAsync: mockSetFeatureSettingMutate })),
  useGetFeatureSettings: vi.fn(() => ({
    data: mockFeatureSettingsData(),
    isError: mockFeatureSettingsIsError(),
    error: mockFeatureSettingsError(),
  })),
}));

async function settleSave(index: number, error?: Error): Promise<void> {
  await act(async () => {
    if (error) saves[index]?.reject(error);
    else saves[index]?.resolve();
  });
}

describe("usePromptDraft", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetPromptDraftMemoryForTest();
    mockSetFeatureSettingMutate.mockClear();
    saves.length = 0;
    mockFeatureSettingsData.mockReturnValue(undefined);
    mockFeatureSettingsIsError.mockReturnValue(false);
    mockFeatureSettingsError.mockReturnValue(null);
    mockSetQueryData.mockClear();
    vi.mocked(toast.error).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns no draft while feature settings are unavailable", () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    expect(result.current.initialDraft).toBeNull();
    expect(result.current.draftFeatureId).toBeNull();
  });

  it("returns null when no draft exists", () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    expect(result.current.initialDraft).toBeNull();
  });

  it("restores the draft from the owning feature settings", () => {
    mockFeatureSettingsData.mockReturnValue([{ key: "draft_prompt", value: "feature draft" }]);

    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    expect(result.current.initialDraft).toBe("feature draft");
    expect(result.current.draftFeatureId).toBe(7);
  });

  it("does not expose a previous feature draft while the next feature settings load", () => {
    mockFeatureSettingsData.mockReturnValueOnce([
      { key: "draft_prompt", value: "feature 7 draft" },
    ]);
    const { result, rerender } = renderHook(
      ({ featureId }: { featureId: number }) => usePromptDraft({ featureId }),
      { initialProps: { featureId: 7 } },
    );
    expect(result.current.initialDraft).toBe("feature 7 draft");

    mockFeatureSettingsData.mockReturnValueOnce(undefined);
    rerender({ featureId: 8 });

    expect(result.current.initialDraft).toBeNull();
  });

  it("treats an empty feature draft setting as no draft", () => {
    mockFeatureSettingsData.mockReturnValue([{ key: "draft_prompt", value: "" }]);

    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    expect(result.current.initialDraft).toBeNull();
  });

  it("saves the draft to the owning feature settings", () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    act(() => result.current.saveDraft("feature-local draft"));
    act(() => vi.advanceTimersByTime(500));

    expect(mockSetFeatureSettingMutate).toHaveBeenCalledWith({
      id: 7,
      data: { key: "draft_prompt", value: "feature-local draft" },
    });
  });

  it("patches the owning feature settings cache only after save succeeds", async () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    expect(mockSetQueryData).not.toHaveBeenCalled();
    act(() => result.current.saveDraft("saved after confirmation"));
    act(() => vi.advanceTimersByTime(500));

    await settleSave(0);

    expect(mockSetQueryData).toHaveBeenCalledWith(
      ["/api/features/7/settings"],
      expect.any(Function),
    );
    const updater = mockSetQueryData.mock.calls[0]?.[1] as
      | ((settings: FeatureSetting[] | undefined) => FeatureSetting[] | undefined)
      | undefined;
    expect(updater?.(undefined)).toBeUndefined();
    expect(updater?.([{ key: "layout_state", value: "{}" }])).toEqual([
      { key: "layout_state", value: "{}" },
      { key: "draft_prompt", value: "saved after confirmation" },
    ]);
  });

  it("does not allocate a new settings cache value for unchanged drafts", async () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    act(() => result.current.saveDraft("same draft"));
    act(() => vi.advanceTimersByTime(500));

    await settleSave(0);

    const updater = mockSetQueryData.mock.calls[0]?.[1] as
      | ((settings: FeatureSetting[] | undefined) => FeatureSetting[] | undefined)
      | undefined;
    const settings = [{ key: "draft_prompt", value: "same draft" }];
    expect(updater?.(settings)).toBe(settings);
  });

  it("debounces multiple saves and persists only the last draft", () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    act(() => {
      result.current.saveDraft("a");
      result.current.saveDraft("ab");
      result.current.saveDraft("abc");
    });
    act(() => vi.advanceTimersByTime(500));

    expect(mockSetFeatureSettingMutate).toHaveBeenCalledTimes(1);
    expect(mockSetFeatureSettingMutate).toHaveBeenCalledWith({
      id: 7,
      data: { key: "draft_prompt", value: "abc" },
    });
  });

  it("flushes a pending draft on unmount", () => {
    const { result, unmount } = renderHook(() => usePromptDraft({ featureId: 7 }));

    act(() => result.current.saveDraft("pending on unmount"));
    unmount();

    expect(mockSetFeatureSettingMutate).toHaveBeenCalledWith({
      id: 7,
      data: { key: "draft_prompt", value: "pending on unmount" },
    });
  });

  it("does not save when no feature owns the prompt", () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: undefined }));

    act(() => result.current.saveDraft("orphan draft"));
    act(() => vi.advanceTimersByTime(500));

    expect(mockSetFeatureSettingMutate).not.toHaveBeenCalled();
  });

  it("saves null as an empty feature draft setting", () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    act(() => result.current.saveDraft(null));
    act(() => vi.advanceTimersByTime(500));

    expect(mockSetFeatureSettingMutate).toHaveBeenCalledWith({
      id: 7,
      data: { key: "draft_prompt", value: "" },
    });
  });

  it("ignores an older save confirmation after a newer clear was requested", async () => {
    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));

    act(() => result.current.saveDraft("already sent"));
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.saveDraft(null));

    await settleSave(0);

    expect(mockSetQueryData).not.toHaveBeenCalled();
  });

  it("does not report a draft load failure when a later settings refresh fails", () => {
    mockFeatureSettingsData.mockReturnValue([{ key: "draft_prompt", value: "kept" }]);
    const { result, rerender } = renderHook(() => usePromptDraft({ featureId: 7 }));
    mockFeatureSettingsIsError.mockReturnValue(true);
    mockFeatureSettingsError.mockReturnValue(new Error("refresh failed"));
    rerender();
    expect(result.current.initialDraft).toBe("kept");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("surfaces draft load and save failures to the user", async () => {
    mockFeatureSettingsIsError.mockReturnValue(true);
    mockFeatureSettingsError.mockReturnValue(new Error("load failed"));

    const { result } = renderHook(() => usePromptDraft({ featureId: 7 }));
    act(() => result.current.saveDraft("will fail"));
    act(() => vi.advanceTimersByTime(500));
    await settleSave(0, new Error("save failed"));

    expect(toast.error).toHaveBeenCalledWith("Could not load draft: load failed", {
      scope: { featureId: 7 },
    });
    expect(toast.error).toHaveBeenCalledWith("Could not save draft: save failed", {
      scope: { featureId: 7 },
    });
  });

  it("drops the draft of a conversation deleted here instead of writing to it", () => {
    // Its conversation moved to another machine: the empty copy here was deleted.
    const { result, unmount } = renderHook(() => usePromptDraft({ featureId: 41 }));
    act(() => result.current.saveDraft(null));
    noteFeatureDeleted(41);
    unmount();

    expect(mockSetFeatureSettingMutate).not.toHaveBeenCalled();
  });

  it("reports a save that fails after its view unmounted", async () => {
    const { result, unmount } = renderHook(() => usePromptDraft({ featureId: 7 }));
    act(() => result.current.saveDraft("pending on unmount"));
    unmount();

    await settleSave(0, new Error("save failed"));
    expect(toast.error).toHaveBeenCalledWith("Could not save draft: save failed", {
      scope: { featureId: 7 },
    });
  });
});
