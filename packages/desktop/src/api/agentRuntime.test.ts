// @vitest-environment happy-dom
import { renderHook, act, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createTestQueryClient } from "@/test-fixtures/query-client";
import {
  useAgentCatalog,
  useAgentProfiles,
  useSetActiveClaudeCodeProfile,
  useUpsertClaudeCodeProfile,
  useDeleteClaudeCodeProfile,
  useUpsertClaudeCodeCustomModel,
  useDeleteClaudeCodeCustomModel,
} from "./agentRuntime";
import { getGetAgentSelectionQueryKey } from "./generated";
import { PROVIDER_IDS } from "@/lib/providers";

const mockCustomInstance = vi.fn();
vi.mock("./client", () => ({
  customInstance: (...args: unknown[]) => mockCustomInstance(...args),
}));

function renderWithSpiedClient<T>(useHook: () => T) {
  const queryClient = createTestQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const { result } = renderHook(useHook, { wrapper });
  return { result, invalidateSpy, queryClient };
}

function renderWithClient<T>(useHook: () => T) {
  const queryClient = createTestQueryClient();
  queryClient.setDefaultOptions({
    queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
    mutations: { retry: false },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return { ...renderHook(useHook, { wrapper }), queryClient };
}

describe("Claude Code profile mutations", () => {
  beforeEach(() => {
    mockCustomInstance.mockReset();
    mockCustomInstance.mockResolvedValue({ ok: true });
  });

  // The active profile env feeds the model probe, so switching profiles must
  // refetch the catalog — otherwise the picker keeps the old profile's models
  // (under Bedrock/Vertex even the model ids differ). Regression for issue #43.
  it("invalidates profiles, the agent catalog and the CLI extensions when activating a profile", async () => {
    const { result, invalidateSpy } = renderWithSpiedClient(() => useSetActiveClaudeCodeProfile());
    await act(async () => {
      await result.current.mutateAsync({ name: "bedrock" });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["claude-code", "profiles"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["agent-profiles", PROVIDER_IDS.CLAUDE_CODE],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["agent-catalog"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: getGetAgentSelectionQueryKey() });
    // The profile can move Claude Code's config dir: skills and MCP servers re-list.
    expect(invalidateSpy).toHaveBeenCalledWith({ predicate: expect.any(Function) });
    expect(invalidateSpy).toHaveBeenCalledTimes(5);
  });

  it("invalidates profiles, the agent catalog and the CLI extensions when upserting a profile", async () => {
    mockCustomInstance.mockResolvedValue({ name: "bedrock", env: {} });
    const { result, invalidateSpy } = renderWithSpiedClient(() => useUpsertClaudeCodeProfile());
    await act(async () => {
      await result.current.mutateAsync({ name: "bedrock", env: { CLAUDE_CODE_USE_BEDROCK: "1" } });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["claude-code", "profiles"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["agent-profiles", PROVIDER_IDS.CLAUDE_CODE],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["agent-catalog"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: getGetAgentSelectionQueryKey() });
    expect(invalidateSpy).toHaveBeenCalledWith({ predicate: expect.any(Function) });
    expect(invalidateSpy).toHaveBeenCalledTimes(5);
  });

  it("invalidates profiles, the agent catalog and the CLI extensions when deleting a profile", async () => {
    const { result, invalidateSpy } = renderWithSpiedClient(() => useDeleteClaudeCodeProfile());
    await act(async () => {
      await result.current.mutateAsync({ name: "bedrock" });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["claude-code", "profiles"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["agent-profiles", PROVIDER_IDS.CLAUDE_CODE],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["agent-catalog"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: getGetAgentSelectionQueryKey() });
    expect(invalidateSpy).toHaveBeenCalledWith({ predicate: expect.any(Function) });
    expect(invalidateSpy).toHaveBeenCalledTimes(5);
  });

  it("marks the generic Claude profile cache invalid in a real QueryClient", async () => {
    const { result, queryClient } = renderWithClient(useSetActiveClaudeCodeProfile);
    const key = ["agent-profiles", PROVIDER_IDS.CLAUDE_CODE, "/work"] as const;
    queryClient.setQueryData(key, { profiles: [] });

    await act(async () => {
      await result.current.mutateAsync({ name: "bedrock" });
    });

    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });
});

describe("custom model selection invalidation", () => {
  beforeEach(() => {
    mockCustomInstance.mockReset();
    mockCustomInstance.mockResolvedValue({ ok: true });
  });

  it("refreshes resolved selections after saving a custom model", async () => {
    const { result, invalidateSpy } = renderWithSpiedClient(() => useUpsertClaudeCodeCustomModel());
    await act(async () => {
      await result.current.mutateAsync({ modelId: "custom", data: { label: "Custom" } });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["claude-code", "custom-models"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["agent-catalog"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: getGetAgentSelectionQueryKey() });
  });

  it("refreshes resolved selections after deleting a custom model", async () => {
    const { result, invalidateSpy } = renderWithSpiedClient(() => useDeleteClaudeCodeCustomModel());
    await act(async () => {
      await result.current.mutateAsync({ modelId: "custom" });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["claude-code", "custom-models"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["agent-catalog"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: getGetAgentSelectionQueryKey() });
  });
});

describe("useAgentCatalog profile scoping", () => {
  beforeEach(() => {
    mockCustomInstance.mockReset();
    mockCustomInstance.mockResolvedValue({ default_provider: "claude_code", providers: [] });
  });

  // Issue #76: switching the prompt-area Claude profile must refetch the model
  // list for that profile. A distinct `profile` makes a distinct cache key and
  // request, so the picker shows the chosen profile's models, not stale ones.
  it("sends the selected profile and keys the cache by it", async () => {
    const { result } = renderWithSpiedClient(() =>
      useAgentCatalog({ cwd: "/work", provider: "claude_code", profile: "bedrock" }),
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockCustomInstance).toHaveBeenCalledWith({
      method: "GET",
      url: "/api/agent-catalog",
      params: { cwd: "/work", provider: "claude_code", profile: "bedrock" },
    });
  });

  it("omits the profile param when none is selected so the backend uses the active profile", async () => {
    const { result } = renderWithSpiedClient(() => useAgentCatalog({ cwd: "/work" }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockCustomInstance).toHaveBeenCalledWith({
      method: "GET",
      url: "/api/agent-catalog",
      params: { cwd: "/work" },
    });
  });
});

describe("useAgentProfiles", () => {
  beforeEach(() => {
    mockCustomInstance.mockReset();
    mockCustomInstance.mockResolvedValue({
      provider: "codex",
      active_profile: "work",
      default_profile: "work",
      profiles: [],
    });
  });

  it("scopes profile discovery by provider and cwd", async () => {
    const { result } = renderWithSpiedClient(() => useAgentProfiles("codex", "/work"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockCustomInstance).toHaveBeenCalledWith({
      method: "GET",
      url: "/api/agent-profiles",
      params: { provider: "codex", cwd: "/work" },
    });
  });
});
