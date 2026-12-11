// @vitest-environment happy-dom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stashFirstPrompt, takeFirstPrompt } from "@/lib/mesh/pending-first-prompt";
import { useWsSessionStore } from "@/stores/ws-session-store";

const SESSION = "ws-remote-node-b-99";
const ws = vi.hoisted(() => ({
  deliverPrompt: vi.fn(),
  setModel: vi.fn(),
  setProvider: vi.fn(),
  setPermissionMode: vi.fn(),
  setAccessMode: vi.fn(),
  setThinkingEffort: vi.fn(),
  initSession: vi.fn(),
}));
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
    const onFailed = vi.fn();
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed));
    await waitFor(() => expect(onFailed).toHaveBeenCalledWith("hello"));
    expect(ws.setProvider).toHaveBeenCalledWith("codex", "gpt-5");
    expect(ws.setProvider.mock.invocationCallOrder[0]).toBeLessThan(
      ws.setPermissionMode.mock.invocationCallOrder[0],
    );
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
});
