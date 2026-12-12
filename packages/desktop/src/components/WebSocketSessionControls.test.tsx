import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@/test-utils";
import { PROVIDER_IDS } from "@/lib/providers";
import type { useAccessModeSetting } from "@/hooks/useAccessModeSetting";
import type { RuntimeSessionConfigSnapshot } from "@/api/generated";
import {
  createWorkspaceActivity,
  WorkspaceActivityProvider,
} from "./workspace-pool/workspace-activity";

const mocks = vi.hoisted(() => ({
  useAgentCatalog: vi.fn(),
  useWebSocketSessionControls: vi.fn(),
  useAgentProfileSelection: vi.fn(),
  useAccessModeSetting: vi.fn(),
  projectSettingMutate: vi.fn(),
}));

vi.mock("@/api/agentRuntime", () => ({ useAgentCatalog: mocks.useAgentCatalog }));
vi.mock("@/hooks/useWebSocketSession", () => ({
  useWebSocketSessionControls: mocks.useWebSocketSessionControls,
}));
vi.mock("@/components/agent-session/useAgentProfileSelection", () => ({
  useAgentProfileSelection: mocks.useAgentProfileSelection,
}));
vi.mock("@/contexts/ResolvedModelContext", () => ({
  useResolvedModelContext: () => ({
    resolveProvider: () => PROVIDER_IDS.CLAUDE_CODE,
    resolveModel: () => "claude-sonnet",
  }),
}));
vi.mock("@/api/generated", () => ({
  getGetProjectSettingsQueryKey: (id: number) => [`/api/projects/${id}/settings`],
  useGetProjectSettings: () => ({ data: {} }),
  useSetProjectSetting: () => ({ mutate: mocks.projectSettingMutate, isPending: false }),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/hooks/useEnabledOptInModes", () => ({ useEnabledOptInModes: () => [] }));
vi.mock("@/hooks/useAccessModeSetting", () => ({
  useAccessModeSetting: mocks.useAccessModeSetting,
}));
vi.mock("@/components/WebSocketSessionPermissionMode", () => ({
  usePermissionModeToggle: () => vi.fn(),
  usePermissionModeSet: () => vi.fn(),
}));

import { useSessionControls } from "./WebSocketSessionControls";

function ws(currentProviderId?: string) {
  return {
    currentSelection: currentProviderId
      ? { providerId: currentProviderId, modelId: "model" }
      : null,
    currentProfile: undefined,
    setProfile: vi.fn(),
    hasBlocks: false,
    runtimeSessionId: "",
    runtimeConfigReady: false,
    accessMode: "default",
    setAccessMode: vi.fn(),
    sendPrompt: vi.fn(),
    sessionConfigSupported: true,
    sessionConfigLoading: false,
    sessionConfigError: null,
    requestSessionConfig: vi.fn(),
  };
}

describe("useSessionControls catalog scoping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useAgentCatalog.mockReturnValue({ data: { providers: [] } });
    mocks.useAccessModeSetting.mockReturnValue(accessSetting());
    mocks.useAgentProfileSelection.mockReturnValue({
      catalogProfile: undefined,
      selectedClaudeProfile: "default",
      activeClaudeProfile: "default",
      claudeProfiles: [],
      claudeProfilesLoading: false,
      claudeProfilesError: false,
      handleClaudeProfileChange: vi.fn(),
    });
  });

  it("does not probe a saved inactive runtime when reopening its conversation", () => {
    const session = {
      ...ws(PROVIDER_IDS.CLAUDE_CODE),
      runtimeSessionId: "saved-runtime",
      sessionConfigSupported: null,
    };
    mocks.useWebSocketSessionControls.mockReturnValue(session);

    const first = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    first.unmount();
    renderHook(() => useSessionControls("session", 1, 1, "/work"));

    expect(session.requestSessionConfig).not.toHaveBeenCalled();
  });

  it("loads configuration when the saved runtime actually becomes ready", () => {
    const session = {
      ...ws(PROVIDER_IDS.CLAUDE_CODE),
      runtimeSessionId: "saved-runtime",
      sessionConfigSupported: null,
    };
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    const { rerender } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    expect(session.requestSessionConfig).not.toHaveBeenCalled();

    mocks.useWebSocketSessionControls.mockReturnValue({ ...session, runtimeConfigReady: true });
    rerender();
    expect(session.requestSessionConfig).toHaveBeenCalledTimes(1);
  });

  it("defers a hidden workspace's configuration probe until it is visible", () => {
    const activity = createWorkspaceActivity(false);
    const session = {
      ...ws(PROVIDER_IDS.CLAUDE_CODE),
      runtimeSessionId: "live-runtime",
      runtimeConfigReady: true,
      sessionConfigSupported: null,
    };
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    renderHook(() => useSessionControls("session", 1, 1, "/work"), {
      wrapper: ({ children }) => (
        <WorkspaceActivityProvider value={activity}>{children}</WorkspaceActivityProvider>
      ),
    });
    expect(session.requestSessionConfig).not.toHaveBeenCalled();

    act(() => activity.set(true));
    expect(session.requestSessionConfig).toHaveBeenCalledTimes(1);
  });

  it("switches to a mode that moves the project default only once the backend saves it", () => {
    mocks.useWebSocketSessionControls.mockReturnValue(ws());
    mocks.projectSettingMutate.mockReset();
    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    expect(result.current.worktreeMode).toBe("from_branch_worktree");

    act(() => result.current.setWorktreeMode("on_branch"));
    expect(mocks.projectSettingMutate).toHaveBeenCalledWith(
      { id: 1, data: { key: "default_worktree_mode", value: "skip" } },
      expect.anything(),
    );
    expect(result.current.worktreeMode).toBe("from_branch_worktree");

    const failed = mocks.projectSettingMutate.mock.calls[0]?.[1] as { onError: (e: Error) => void };
    act(() => failed.onError(new Error("disk full")));
    expect(result.current.worktreeMode).toBe("from_branch_worktree");

    act(() => result.current.setWorktreeMode("on_branch"));
    const saved = mocks.projectSettingMutate.mock.calls[1]?.[1] as { onSuccess: () => void };
    act(() => saved.onSuccess());
    expect(result.current.worktreeMode).toBe("on_branch");
  });

  it("applies a branch-specific mode at once: it is the conversation's pick, not a setting", () => {
    mocks.useWebSocketSessionControls.mockReturnValue(ws());
    mocks.projectSettingMutate.mockReset();
    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    act(() => result.current.setWorktreeMode("from_branch"));
    expect(result.current.worktreeMode).toBe("from_branch");
    expect(mocks.projectSettingMutate).not.toHaveBeenCalled();
  });

  it("queues input during compaction and restores steering when it finishes", () => {
    const session = { ...ws("codex_cli"), isCompacting: true };
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    mocks.useAgentCatalog.mockReturnValue({
      data: { providers: [{ id: "codex_cli", steering_acknowledged: true, models: [] }] },
    });
    const { result, rerender } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    expect(result.current.steeringAcknowledged).toBe(false);
    mocks.useWebSocketSessionControls.mockReturnValue({ ...session, isCompacting: false });
    rerender();
    expect(result.current.steeringAcknowledged).toBe(true);
  });

  it.each([true, false])(
    "uses the session receipt capability when the cached catalog disagrees (%s)",
    (supported) => {
      mocks.useWebSocketSessionControls.mockReturnValue({
        ...ws("installed-provider"),
        supportsPromptReceipts: supported,
      });
      mocks.useAgentCatalog.mockReturnValue({
        data: {
          providers: [{ id: "installed-provider", steering_acknowledged: !supported, models: [] }],
        },
      });
      const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
      expect(result.current.steeringAcknowledged).toBe(supported);
    },
  );

  it("uses the native mode choices once an installed provider starts", () => {
    const providerId = "example-acp";
    const modes = [
      { id: "default", label: "Default" },
      { id: "acceptEdits", label: "Accept edits" },
      { id: "auto", label: "Auto" },
      { id: "plan", label: "Plan" },
    ];
    const session = {
      ...ws(providerId),
      runtimeSessionId: "native",
      runtimeConfigReady: true,
      sessionConfig: null,
    };
    mocks.useAgentCatalog.mockReturnValue({
      data: {
        providers: [
          {
            id: providerId,
            origin: "installed_local",
            status: "available",
            models: [],
            modes,
            access_modes: [
              { id: "default", label: "Sandboxed" },
              { id: "fullAccess", label: "Extended" },
            ],
          },
        ],
      },
    });
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    const { result, rerender } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    expect(result.current.providerModes).toEqual(modes);

    const config: RuntimeSessionConfigSnapshot = {
      options: [
        {
          id: "agent-mode",
          name: "Mode",
          category: "mode",
          type: "select",
          current_value: "default",
          choices: {
            layout: "ungrouped",
            options: [
              {
                value: "default",
                name: "Default",
                _meta: { cadencr: { permissionMode: "default" } },
              },
              {
                value: "accept-edits",
                name: "Accept edits",
                _meta: { cadencr: { permissionMode: "acceptEdits" } },
              },
              { value: "plan", name: "Plan", _meta: { cadencr: { permissionMode: "plan" } } },
            ],
          },
        },
      ],
    };
    config.options.push({
      id: "sandbox",
      name: "Access",
      type: "select",
      current_value: "on",
      _meta: { cadencr: { role: "access_mode" } },
      choices: {
        layout: "ungrouped",
        options: [
          { value: "on", name: "Restricted", _meta: { cadencr: { accessMode: "default" } } },
          { value: "off", name: "Extended", _meta: { cadencr: { accessMode: "fullAccess" } } },
          { value: "review", name: "Review", _meta: { cadencr: { accessMode: "autoReview" } } },
        ],
      },
    });
    mocks.useAgentCatalog.mockReturnValue({
      data: {
        providers: [
          { id: providerId, label: "Acme", models: [], modes: modes.slice(0, 1), access_modes: [] },
        ],
      },
    });
    mocks.useWebSocketSessionControls.mockReturnValue({
      ...session,
      sessionConfig: config,
      boundModes: {
        id: providerId,
        modes,
        access_modes: [
          { id: "default", label: "Sandboxed" },
          { id: "fullAccess", label: "Extended" },
        ],
      },
    });
    rerender();
    expect(result.current.providerAccessModes.map(({ id }) => id)).toEqual([
      "default",
      "fullAccess",
    ]);
    expect(mocks.useAccessModeSetting).toHaveBeenLastCalledWith({
      providerLabel: "Acme",
      settingKey: "provider_access_mode.example-acp",
    });
    expect(result.current.providerModes?.map(({ id }) => id)).toEqual([
      "default",
      "acceptEdits",
      "plan",
    ]);
    mocks.useWebSocketSessionControls.mockReturnValue({
      ...session,
      runtimeSessionId: "replacement",
    });
    rerender();
    expect(result.current.providerAccessModes).toEqual([]);
    expect(result.current.providerModes).toEqual(modes.slice(0, 1));
  });

  it("deduplicates the runtime catalog with the unscoped base query when no profile is selected", () => {
    mocks.useWebSocketSessionControls.mockReturnValue(ws());
    renderHook(() => useSessionControls("session", 1, 1, "/work"));

    expect(mocks.useAgentCatalog).toHaveBeenNthCalledWith(1, {
      cwd: "/work",
      enabled: undefined,
    });
    expect(mocks.useAgentCatalog).toHaveBeenNthCalledWith(2, {
      cwd: "/work",
      provider: undefined,
      profile: undefined,
      enabled: true,
    });
  });

  it("pairs a selected profile with the confirmed session provider", () => {
    mocks.useWebSocketSessionControls.mockReturnValue(ws(PROVIDER_IDS.CODEX_CLI));
    mocks.useAgentCatalog.mockReturnValueOnce({
      data: {
        providers: [
          {
            id: PROVIDER_IDS.CODEX_CLI,
            profile_capability: { supports_config_inheritance: true },
          },
        ],
      },
    });
    mocks.useAgentProfileSelection.mockReturnValue({
      catalogProfile: "non-active-profile",
      selectedClaudeProfile: "non-active-profile",
      activeClaudeProfile: "default",
      claudeProfiles: [],
      claudeProfilesLoading: false,
      claudeProfilesError: false,
      handleClaudeProfileChange: vi.fn(),
    });

    renderHook(() => useSessionControls("session", 1, 1, "/work"));

    expect(mocks.useAgentCatalog).toHaveBeenNthCalledWith(2, {
      cwd: "/work",
      provider: PROVIDER_IDS.CODEX_CLI,
      profile: "non-active-profile",
      enabled: true,
    });
  });

  it("applies the displayed access default to an empty initialized session before sending", () => {
    const session = ws(PROVIDER_IDS.CODEX_CLI);
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    mocks.useAccessModeSetting.mockReturnValue(accessSetting({ globalAccessMode: "autoReview" }));

    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));

    expect(result.current.accessMode).toBe("autoReview");
    expect(session.setAccessMode).not.toHaveBeenCalled();
    result.current.ws.sendPrompt("first message");

    expect(session.setAccessMode).toHaveBeenCalledWith("autoReview");
    expect(session.sendPrompt).toHaveBeenCalledWith("first message");
    expect(session.setAccessMode.mock.invocationCallOrder[0]).toBeLessThan(
      session.sendPrompt.mock.invocationCallOrder[0],
    );
  });

  it("records the first-prompt choice even when it matches the pre-init seed", () => {
    const session = ws(PROVIDER_IDS.CODEX_CLI);
    mocks.useWebSocketSessionControls.mockReturnValue(session);

    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    result.current.ws.sendPrompt("first message", { claudeProfile: "selected-profile" });

    expect(session.setAccessMode).toHaveBeenCalledWith("default");
    expect(session.sendPrompt).toHaveBeenCalledWith("first message", {
      claudeProfile: "selected-profile",
    });
    expect(session.setAccessMode.mock.invocationCallOrder[0]).toBeLessThan(
      session.sendPrompt.mock.invocationCallOrder[0],
    );
  });

  it("repairs the session mode when the chosen chip already matches the workspace default", () => {
    const session = ws(PROVIDER_IDS.CODEX_CLI);
    const setting = accessSetting({ globalAccessMode: "autoReview" });
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    mocks.useAccessModeSetting.mockReturnValue(setting);

    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    result.current.handleAccessModeChange("autoReview");

    expect(session.setAccessMode).toHaveBeenCalledWith("autoReview");
    expect(setting.handleAccessModeChange).not.toHaveBeenCalled();
  });

  it.each([{ isLoading: true }, { isPending: true }, { isError: true }])(
    "does not synchronize an unsettled access default: %j",
    (state) => {
      const session = { ...ws(PROVIDER_IDS.CODEX_CLI), accessMode: "autoReview" };
      mocks.useWebSocketSessionControls.mockReturnValue(session);
      mocks.useAccessModeSetting.mockReturnValue(accessSetting(state));

      const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
      result.current.ws.sendPrompt("message from another tab");

      expect(session.setAccessMode).not.toHaveBeenCalled();
      expect(session.sendPrompt).toHaveBeenCalledWith("message from another tab");
      expect(result.current.accessMode).toBe("autoReview");
      expect(result.current.isAccessModePending).toBe(!state.isError);
    },
  );

  it("preserves the session access mode after its first message", () => {
    const session = { ...ws(PROVIDER_IDS.CODEX_CLI), runtimeSessionId: "thread-1" };
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    mocks.useAccessModeSetting.mockReturnValue(accessSetting({ globalAccessMode: "autoReview" }));

    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    result.current.ws.sendPrompt("next message");

    expect(result.current.accessMode).toBe("default");
    expect(result.current.isAccessModePending).toBe(false);
    expect(session.setAccessMode).not.toHaveBeenCalled();
    expect(result.current.ws).toBe(session);
  });

  it("preserves a confirmed first message while the runtime id is still arriving", () => {
    const session = {
      ...ws(PROVIDER_IDS.CODEX_CLI),
      hasBlocks: true,
    };
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    mocks.useAccessModeSetting.mockReturnValue(accessSetting({ globalAccessMode: "autoReview" }));

    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    result.current.ws.sendPrompt("next message");

    expect(session.setAccessMode).not.toHaveBeenCalled();
    expect(result.current.accessMode).toBe("default");
  });

  it("preserves providers without access modes", () => {
    const session = ws(PROVIDER_IDS.CLAUDE_CODE);
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    mocks.useAccessModeSetting.mockReturnValue(
      accessSetting({ providerLabel: null, globalAccessMode: "autoReview" }),
    );

    const { result } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    result.current.ws.sendPrompt("first message");

    expect(result.current.accessMode).toBe("default");
    expect(session.setAccessMode).not.toHaveBeenCalled();
    expect(session.sendPrompt).toHaveBeenCalledWith("first message");
    expect(result.current.ws).toBe(session);
  });

  it("keeps the send action stable when the session snapshot changes", () => {
    const session = ws(PROVIDER_IDS.CODEX_CLI);
    mocks.useWebSocketSessionControls.mockReturnValue(session);
    const { result, rerender } = renderHook(() => useSessionControls("session", 1, 1, "/work"));
    const sendPrompt = result.current.ws.sendPrompt;

    mocks.useWebSocketSessionControls.mockReturnValue({ ...session, fastMode: true });
    rerender();

    expect(result.current.ws.sendPrompt).toBe(sendPrompt);
  });
});

function accessSetting(overrides: Partial<ReturnType<typeof useAccessModeSetting>> = {}) {
  return {
    globalAccessMode: "default",
    isError: false,
    isLoading: false,
    isPending: false,
    providerLabel: "Codex",
    handleAccessModeChange: vi.fn(),
    ...overrides,
  };
}
