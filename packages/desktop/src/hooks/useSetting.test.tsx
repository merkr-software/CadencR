import { QueryClientProvider } from "@tanstack/react-query";
import type { AxiosRequestConfig } from "axios";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/lib/toast";
import { act, renderHook, waitFor } from "@/test-utils";
import { getGetWorkspaceSettingQueryKey } from "@/api/generated";
import { getWorkspaceSettingsQueryKey, useGetWorkspaceSettings } from "@/api/settings";
import { LANGUAGE_SETTING } from "@/lib/i18n/languages";
import {
  emptyWorkspaceSettings,
  seedWorkspaceSetting,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { createTestQueryClient } from "@/test-utils";
import { readConfirmedSetting } from "./setting-persistence";
import { useSetting } from "./useSetting";

const { mockCustomInstance } = vi.hoisted(() => ({
  mockCustomInstance: vi.fn<(config: AxiosRequestConfig) => Promise<unknown>>(),
}));

vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  customInstance: mockCustomInstance,
}));

function queryWrapper(queryClient: ReturnType<typeof createTestQueryClient>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function renderWithClient<T>(queryClient: ReturnType<typeof createTestQueryClient>, hook: () => T) {
  return renderHook(hook, { wrapper: queryWrapper(queryClient) });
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

  it("skips reading while enabled is false and fetches once enabled", async () => {
    const queryClient = createTestQueryClient();
    mockCustomInstance.mockResolvedValue({ value: '{"worktree":"new"}' });

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useSetting("virtual_skill_config.review", { enabled }),
      { wrapper: queryWrapper(queryClient), initialProps: { enabled: false } },
    );

    expect(result.current.value).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isFetched).toBe(false);
    expect(mockCustomInstance).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => expect(result.current.value).toBe('{"worktree":"new"}'));
    expect(mockCustomInstance).toHaveBeenCalledTimes(1);
  });

  it("fetches virtual_skill_config.* from the server even when bulk settings are cached", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(getWorkspaceSettingsQueryKey(), []);
    mockCustomInstance.mockResolvedValue({ value: '{"worktree":"new"}' });

    const { result } = renderWithClient(queryClient, () =>
      useSetting("virtual_skill_config.review"),
    );

    await waitFor(() => expect(result.current.value).toBe('{"worktree":"new"}'));
    expect(mockCustomInstance).toHaveBeenCalledTimes(1);
    expect(mockCustomInstance).toHaveBeenCalledWith(
      expect.objectContaining({ url: "/api/workspace/settings/virtual_skill_config.review" }),
    );
  });

  it("retries compare-and-swap updates on concurrent conflicts, including creation", async () => {
    const queryClient = createTestQueryClient();
    unsetSettings("virtual_skill_config.review")(queryClient);
    const otherClientsValue = JSON.stringify({
      target: { providerId: "codex", modelId: "gpt-5" },
    });
    const mergedValue = JSON.stringify({
      target: { providerId: "codex", modelId: "gpt-5" },
      worktree: "new",
    });
    mockCustomInstance
      // First attempt (expected_value: null) loses the race and receives the winner's value.
      .mockResolvedValueOnce({ value: otherClientsValue })
      // Retry merges worktree onto the winner's value and succeeds.
      .mockResolvedValueOnce({ value: mergedValue });

    const { result } = renderWithClient(queryClient, () =>
      useSetting("virtual_skill_config.review"),
    );

    await act(async () => {
      const ok = await result.current.setValue(
        (confirmed) => {
          const parsed = confirmed ? (JSON.parse(confirmed) as Record<string, unknown>) : {};
          return JSON.stringify({ ...parsed, worktree: "new" });
        },
        { compareAndSwap: true },
      );
      expect(ok).toBe(true);
    });

    expect(mockCustomInstance).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: "PUT",
        url: "/api/workspace/settings/virtual_skill_config.review",
        data: { value: JSON.stringify({ worktree: "new" }), expected_value: null },
      }),
    );
    expect(mockCustomInstance).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: "PUT",
        url: "/api/workspace/settings/virtual_skill_config.review",
        data: { value: mergedValue, expected_value: otherClientsValue },
      }),
    );
    expect(result.current.value).toBe(mergedValue);
  });

  it("toasts and resolves false when compare-and-swap conflicts exhaust retries", async () => {
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
    try {
      const queryClient = createTestQueryClient();
      emptyWorkspaceSettings(queryClient);
      unsetSettings("virtual_skill_config.review")(queryClient);
      let counter = 0;
      mockCustomInstance.mockImplementation(async (config) => {
        if (config.method === "PUT") {
          counter += 1;
          return { value: JSON.stringify({ worktree: counter % 2 === 0 ? "new" : "project" }) };
        }
        return { value: JSON.stringify({ worktree: "project" }) };
      });

      const { result } = renderWithClient(queryClient, () =>
        useSetting("virtual_skill_config.review", { staleTime: Infinity }),
      );
      await act(async () => {
        const ok = await result.current.setValue((confirmed) => `${confirmed ?? ""}-x`, {
          compareAndSwap: true,
        });
        expect(ok).toBe(false);
      });

      expect(counter).toBe(4);
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining("Concurrent update conflict"),
      );
      // Single-read keys never invalidate the bulk settings cache on conflict/error.
      expect(queryClient.getQueryState(getWorkspaceSettingsQueryKey())?.isInvalidated).toBe(false);
    } finally {
      toastError.mockRestore();
    }
  });

  it("skips syncing virtual_skill_config.* from bulk fetches and drops errored cache in readConfirmedSetting", async () => {
    const queryClient = createTestQueryClient();
    const key = getGetWorkspaceSettingQueryKey("virtual_skill_config.review");
    seedWorkspaceSetting("virtual_skill_config.review", '{"worktree":"new"}')(queryClient);
    await queryClient.invalidateQueries({ queryKey: key });
    // Bulk settings response omits corrupt/single-read keys; sync must not overwrite them.
    mockCustomInstance.mockResolvedValueOnce([]);

    const bulk = renderWithClient(queryClient, () => useGetWorkspaceSettings());
    await waitFor(() => expect(bulk.result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(key)).toEqual({ value: '{"worktree":"new"}' });
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);

    // An errored single-key query must return `undefined` from readConfirmedSetting even with stale data.
    mockCustomInstance.mockRejectedValueOnce(new Error("SETTINGS_INVALID"));
    await queryClient.refetchQueries({ queryKey: key }).catch(() => {});
    expect(queryClient.getQueryState(key)?.status).toBe("error");
    expect(readConfirmedSetting(queryClient, "virtual_skill_config.review")).toBeUndefined();
  });

  it("does not re-render disabled useSetting hooks when the cached key updates", () => {
    const queryClient = createTestQueryClient();
    let renders = 0;
    renderWithClient(queryClient, () => {
      renders += 1;
      return useSetting("claude_bypass_permissions_enabled", { enabled: false });
    });
    expect(renders).toBe(1);

    act(() => {
      queryClient.setQueryData(
        getGetWorkspaceSettingQueryKey("claude_bypass_permissions_enabled"),
        {
          value: "true",
        },
      );
    });
    expect(renders).toBe(1);
  });
});
