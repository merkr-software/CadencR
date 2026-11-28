import { QueryClientProvider } from "@tanstack/react-query";
import type { AxiosRequestConfig } from "axios";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@/test-utils";
import { getGetWorkspaceSettingQueryKey } from "@/api/generated";
import { getWorkspaceSettingsQueryKey, useGetWorkspaceSettings } from "@/api/settings";
import { LANGUAGE_SETTING } from "@/lib/i18n/languages";
import { createTestQueryClient } from "@/test-utils";
import { useSetting } from "./useSetting";

const { mockCustomInstance } = vi.hoisted(() => ({
  mockCustomInstance: vi.fn<(config: AxiosRequestConfig) => Promise<unknown>>(),
}));

vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  customInstance: mockCustomInstance,
}));

function renderWithClient<T>(queryClient: ReturnType<typeof createTestQueryClient>, hook: () => T) {
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return renderHook(hook, { wrapper: Wrapper });
}

describe("useSetting bulk seeding", () => {
  beforeEach(() => {
    mockCustomInstance.mockReset();
    mockCustomInstance.mockResolvedValue({ value: "from-server" });
  });

  it("seeds from the cached bulk settings list without firing a per-key GET", () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getWorkspaceSettingsQueryKey(), [
      { key: "editor_vim_mode_level", value: "normal" },
    ]);

    const { result } = renderWithClient(queryClient, () => useSetting("editor_vim_mode_level"));

    expect(result.current.value).toBe("normal");
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isFetched).toBe(true);
    expect(mockCustomInstance).not.toHaveBeenCalled();
  });

  it("seeds unset keys as null from a fresh bulk list without fetching", () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getWorkspaceSettingsQueryKey(), [{ key: "other_key", value: "1" }]);

    const { result } = renderWithClient(queryClient, () => useSetting("missing_key"));

    expect(result.current.value).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(mockCustomInstance).not.toHaveBeenCalled();
  });

  it("still fetches ui_language from the server even when bulk settings are cached", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getWorkspaceSettingsQueryKey(), [
      { key: LANGUAGE_SETTING, value: "en-US" },
    ]);
    mockCustomInstance.mockResolvedValue({ value: "fr-FR" });

    const { result } = renderWithClient(queryClient, () => useSetting(LANGUAGE_SETTING));

    await waitFor(() => expect(result.current.value).toBe("fr-FR"));
    expect(mockCustomInstance).toHaveBeenCalledTimes(1);
    expect(mockCustomInstance).toHaveBeenCalledWith(
      expect.objectContaining({ url: `/api/workspace/settings/${LANGUAGE_SETTING}` }),
    );
  });

  it("does not seed from an invalidated bulk cache", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getWorkspaceSettingsQueryKey(), [
      { key: "editor_vim_mode_level", value: "stale" },
    ]);
    await queryClient.invalidateQueries({ queryKey: getWorkspaceSettingsQueryKey() });
    mockCustomInstance.mockResolvedValue({ value: "fresh" });

    const { result } = renderWithClient(queryClient, () => useSetting("editor_vim_mode_level"));

    await waitFor(() => expect(result.current.value).toBe("fresh"));
    expect(mockCustomInstance).toHaveBeenCalledTimes(1);
  });

  it("keeps writes and confirmed updates working on a bulk-seeded setting", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getWorkspaceSettingsQueryKey(), [
      { key: "editor_vim_mode_level", value: "off" },
    ]);
    mockCustomInstance.mockResolvedValue({ value: "normal" });

    const { result } = renderWithClient(queryClient, () => useSetting("editor_vim_mode_level"));
    expect(result.current.value).toBe("off");

    await act(async () => {
      await expect(result.current.setValue("normal")).resolves.toBe(true);
    });

    expect(result.current.value).toBe("normal");
    expect(queryClient.getQueryData(getWorkspaceSettingsQueryKey())).toEqual([
      { key: "editor_vim_mode_level", value: "normal" },
    ]);
  });

  it("does not publish malformed bulk settings to per-key queries", async () => {
    const queryClient = createTestQueryClient();
    const queryKey = getGetWorkspaceSettingQueryKey("editor_vim_mode_level");
    queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
    queryClient.setQueryData(queryKey, { value: "normal" });
    await queryClient.invalidateQueries({ queryKey });
    mockCustomInstance.mockResolvedValue([{ key: "editor_vim_mode_level", value: 42 }]);

    const bulk = renderWithClient(queryClient, () => useGetWorkspaceSettings());
    await waitFor(() => expect(bulk.result.current.isError).toBe(true));

    expect(queryClient.getQueryData(getWorkspaceSettingsQueryKey())).toBeUndefined();
    expect(queryClient.getQueryData(queryKey)).toEqual({ value: "normal" });
  });

  it("refreshes invalidated restored per-key entries when the bulk query settles", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getGetWorkspaceSettingQueryKey("editor_vim_mode_level"), {
      value: "old",
    });
    await queryClient.invalidateQueries({
      queryKey: getGetWorkspaceSettingQueryKey("editor_vim_mode_level"),
    });
    mockCustomInstance.mockResolvedValue([{ key: "editor_vim_mode_level", value: "normal" }]);

    const bulk = renderWithClient(queryClient, () => useGetWorkspaceSettings());
    await waitFor(() => expect(bulk.result.current.isSuccess).toBe(true));
    expect(mockCustomInstance).toHaveBeenCalledTimes(1);

    // Mounting useSetting after bulk settled must not fire a redundant per-key GET.
    const single = renderWithClient(queryClient, () => useSetting("editor_vim_mode_level"));
    expect(single.result.current.value).toBe("normal");
    expect(single.result.current.isFetched).toBe(true);
    expect(mockCustomInstance).toHaveBeenCalledTimes(1);
  });
});
