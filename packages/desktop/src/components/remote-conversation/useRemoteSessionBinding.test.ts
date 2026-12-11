// @vitest-environment happy-dom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stashFirstPrompt, takeFirstPrompt } from "@/lib/mesh/pending-first-prompt";
import { queryClient } from "@/lib/queryClient";
import { useWsSessionStore } from "@/stores/ws-session-store";

const SESSION = "ws-remote-node-b-99";
const ws = vi.hoisted(() => ({
  deliverPrompt: vi.fn(),
  setModel: vi.fn(),
  setProvider: vi.fn(),
  setPermissionMode: vi.fn(),
  setAccessMode: vi.fn(),
  setThinkingEffort: vi.fn(),
  setFastMode: vi.fn(),
  queueRuntimeOverride: vi.fn(),
  initSession: vi.fn(),
}));
const machine = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/mesh/machine-registry", () => ({
  getMachineClient: (nodeId: string) => (nodeId === "node-b" ? machine : null),
  requireMachineClient: () => machine,
}));
const toasts = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toasts.info, error: vi.fn() } }));

/** That machine's catalog and profiles, for the profile and Fast mode checks. */
function machineOffers(profiles: string[], fastModels: string[]): void {
  machine.get.mockImplementation(async (url: string) => {
    if (url === "/api/agent-profiles")
      return { profiles: profiles.map((id) => ({ id, label: id, is_default: false })) };
    return {
      providers: [
        {
          id: "claude_code",
          profile_capability: { supports_config_inheritance: false },
          models: ["sonnet", "haiku"].map((id) => ({
            id,
            supports_fast_mode: fastModels.includes(id),
          })),
        },
      ],
    };
  });
}
/** The machine's new session's own modes, as `seedSession` writes them. */
const SAME_SETTINGS = {
  permissionMode: "default",
  accessMode: "default",
  thinkingEffort: undefined,
} as const;
vi.mock("@/hooks/useWebSocketSession", () => ({
  useWebSocketSessionControls: () => ({
    ...ws,
    isConnected: true,
    currentSelection: null,
  }),
}));

const { useRemoteSessionBinding } = await import("./useRemoteSessionBinding");

function seedSession(serverSessionId: string, providerId = "claude_code"): void {
  const store = useWsSessionStore.getState();
  useWsSessionStore.setState({
    sessions: {
      ...store.sessions,
      [SESSION]: {
        ...(store.sessions[SESSION] ?? {}),
        serverSessionId,
        persistedLoaded: true,
        currentSelection: { providerId, modelId: "sonnet" },
        permissionMode: "default",
        accessMode: "default",
      } as never,
    },
  });
}

beforeEach(() => {
  for (const mock of Object.values(ws)) mock.mockReset();
  machine.get.mockReset();
  queryClient.clear();
  toasts.info.mockReset();
  vi.spyOn(useWsSessionStore.getState(), "connect").mockImplementation(() => undefined);
  vi.spyOn(useWsSessionStore.getState(), "requestSlashCommands").mockImplementation(
    () => undefined,
  );
});

describe("useRemoteSessionBinding", () => {
  it("sends the first prompt of a conversation started from here once the session is bound", async () => {
    ws.deliverPrompt.mockResolvedValue(undefined);
    stashFirstPrompt(SESSION, {
      text: "fix the bug",
      options: { branchSetup: { kind: "new_worktree", baseBranch: null } },
      selection: { providerId: "claude_code", modelId: "haiku" },
      settings: SAME_SETTINGS,
    });
    seedSession("");
    const onFailed = vi.fn();
    const { rerender } = renderHook(() =>
      useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed),
    );
    expect(ws.deliverPrompt).not.toHaveBeenCalled();
    seedSession("server-1");
    rerender();
    await waitFor(() =>
      expect(ws.deliverPrompt).toHaveBeenCalledWith("fix the bug", {
        branchSetup: { kind: "new_worktree", baseBranch: null },
      }),
    );
    expect(ws.setModel).toHaveBeenCalledWith("haiku", "claude_code");
    expect(ws.setProvider).not.toHaveBeenCalled();
    expect(takeFirstPrompt(SESSION)).toBeNull();
    // Delivered: the copy kept for a reload goes too.
    await waitFor(() =>
      expect(localStorage.getItem(`cadencr:remote-first-prompt:${SESSION}`)).toBeNull(),
    );
    // A model switch resets the modes there: the composer's go again, even unchanged.
    expect(ws.setPermissionMode).toHaveBeenCalledWith("default");
    // Claude has no access axis: none is sent (it would be refused).
    expect(ws.setAccessMode).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("switches provider first when the machine's default differs, and gives a failed prompt back", async () => {
    ws.deliverPrompt.mockRejectedValue(new Error("closed"));
    stashFirstPrompt(SESSION, {
      text: "hello",
      options: {},
      selection: { providerId: "codex", modelId: "gpt-5" },
      settings: SAME_SETTINGS,
    });
    seedSession("server-1");
    const onFailed = vi.fn(() => true);
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed));
    await waitFor(() => expect(onFailed).toHaveBeenCalledWith("hello"));
    expect(ws.setProvider).toHaveBeenCalledWith("codex", "gpt-5");
    expect(ws.setProvider.mock.invocationCallOrder[0]).toBeLessThan(
      ws.setPermissionMode.mock.invocationCallOrder[0],
    );
    // Back in the composer: nothing is kept to send again.
    expect(localStorage.getItem(`cadencr:remote-first-prompt:${SESSION}`)).toBeNull();
  });

  it("keeps a failed prompt no composer took back, to send when the conversation reopens", async () => {
    ws.deliverPrompt.mockRejectedValueOnce(new Error("closed")).mockResolvedValue(undefined);
    stashFirstPrompt(SESSION, {
      text: "still here",
      options: {},
      selection: null,
      settings: SAME_SETTINGS,
    });
    seedSession("server-1");
    const onFailed = vi.fn(() => false);
    const first = renderHook(() =>
      useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed),
    );
    await waitFor(() => expect(onFailed).toHaveBeenCalledWith("still here"));
    first.unmount();

    renderHook(() =>
      useRemoteSessionBinding(
        SESSION,
        99,
        "/data/app",
        true,
        vi.fn(() => true),
      ),
    );
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalledTimes(2));
    expect(ws.deliverPrompt).toHaveBeenLastCalledWith("still here", {});
  });

  it("sends nothing but the prompt when the session already has every pick", async () => {
    ws.deliverPrompt.mockResolvedValue(undefined);
    stashFirstPrompt(SESSION, {
      text: "as is",
      options: {},
      selection: { providerId: "claude_code", modelId: "sonnet" },
      settings: SAME_SETTINGS,
    });
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalledWith("as is", {}));
    for (const setter of [ws.setModel, ws.setProvider, ws.setPermissionMode, ws.setAccessMode])
      expect(setter).not.toHaveBeenCalled();
  });

  it("applies the composer's modes before the prompt when they differ from the machine's", async () => {
    ws.deliverPrompt.mockResolvedValue(undefined);
    stashFirstPrompt(SESSION, {
      text: "plan it",
      options: {},
      // Codex has an access axis; same provider and model: only what differs is sent.
      selection: { providerId: "codex_cli", modelId: "sonnet" },
      settings: { permissionMode: "plan", accessMode: "fullAccess", thinkingEffort: "high" },
    });
    seedSession("server-1", "codex_cli");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalledWith("plan it", {}));
    expect(ws.setPermissionMode).toHaveBeenCalledWith("plan");
    expect(ws.setAccessMode).toHaveBeenCalledWith("fullAccess");
    expect(ws.setThinkingEffort).toHaveBeenCalledWith("high");
    const modesSent = ws.setPermissionMode.mock.invocationCallOrder[0];
    expect(modesSent).toBeLessThan(ws.deliverPrompt.mock.invocationCallOrder[0]);
  });

  it("sends the profile and Fast mode picked here when that machine has them", async () => {
    ws.deliverPrompt.mockResolvedValue(undefined);
    ws.setFastMode.mockResolvedValue(undefined);
    machineOffers(["work"], ["sonnet"]);
    stashFirstPrompt(SESSION, {
      text: "go",
      options: {},
      selection: { providerId: "claude_code", modelId: "sonnet" },
      settings: { ...SAME_SETTINGS, claudeProfile: "work", fastMode: true },
    });
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() =>
      expect(ws.deliverPrompt).toHaveBeenCalledWith("go", { claudeProfile: "work" }),
    );
    expect(ws.setFastMode).toHaveBeenCalledWith(true);
    expect(ws.setFastMode.mock.invocationCallOrder[0]).toBeLessThan(
      ws.deliverPrompt.mock.invocationCallOrder[0],
    );
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("says why the profile and Fast mode stay behind when that machine lacks them", async () => {
    ws.deliverPrompt.mockResolvedValue(undefined);
    machineOffers(["home"], []);
    stashFirstPrompt(SESSION, {
      text: "go",
      options: {},
      selection: { providerId: "claude_code", modelId: "sonnet" },
      settings: { ...SAME_SETTINGS, claudeProfile: "work", fastMode: true },
    });
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalled());
    expect(ws.deliverPrompt.mock.calls[0]?.[1]?.claudeProfile).toBeUndefined();
    expect(ws.setFastMode).not.toHaveBeenCalled();
    expect(toasts.info).toHaveBeenCalledTimes(2);
  });
});
