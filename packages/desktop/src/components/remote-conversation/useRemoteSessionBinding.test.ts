// @vitest-environment happy-dom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  returnedFirstPrompt,
  stashFirstPrompt,
  takeFirstPrompt,
  type PendingFirstPrompt,
} from "@/lib/mesh/pending-first-prompt";
import { queryClient } from "@/lib/queryClient";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { CommandOutcome } from "@/stores/ws-session-transport";
import type { AgentBlockData } from "@/types/agent-block";

const SESSION = "ws-remote-node-b-99";
const OTHER = "ws-remote-node-c-7";
const UUID = "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
const KEY = `cadencr:remote-first-prompt:${SESSION}`;
/** The store's actions the first prompt drives, each called with the session id first. */
const ws = vi.hoisted(() => ({
  deliverPrompt: vi.fn(),
  setModel: vi.fn(),
  setProvider: vi.fn(),
  setPermissionMode: vi.fn(),
  setAccessMode: vi.fn(),
  setThinkingEffort: vi.fn(),
  setFastMode: vi.fn(),
  queueRuntimeOverride: vi.fn(),
  awaitPendingCommands: vi.fn(),
}));
const machine = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/mesh/machine-registry", () => ({
  getMachineClient: (nodeId: string) => (nodeId === "node-b" ? machine : null),
  requireMachineClient: () => machine,
}));
const toasts = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { info: toasts.info, error: vi.fn() } }));
vi.mock("@/hooks/useWebSocketSession", () => ({
  useWebSocketSessionControls: () => ({
    initSession: vi.fn(),
    isConnected: true,
    currentSelection: null,
  }),
}));

const { useRemoteSessionBinding } = await import("./useRemoteSessionBinding");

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

function firstPrompt(overrides: Partial<PendingFirstPrompt>): PendingFirstPrompt {
  return {
    messageUuid: UUID,
    text: "fix the bug",
    options: {},
    selection: null,
    settings: SAME_SETTINGS,
    ...overrides,
  };
}

function seedSession(serverSessionId: string, providerId = "claude_code", id = SESSION): void {
  const store = useWsSessionStore.getState();
  useWsSessionStore.setState({
    sessions: {
      ...store.sessions,
      [id]: {
        ...(store.sessions[id] ?? {}),
        serverSessionId,
        isConnected: true,
        persistedLoaded: true,
        blocks: store.sessions[id]?.blocks ?? [],
        currentSelection: { providerId, modelId: "sonnet" },
        permissionMode: "default",
        accessMode: "default",
      } as never,
    },
  });
}

/** The machine stored the prompt: its copy, with a database id, reaches the history. */
function machineStores(sessionId: string, messageUuid: string): void {
  const block: AgentBlockData = {
    id: "msg-1",
    type: "user_message",
    content: "stored",
    isError: false,
    messageDbId: 1,
    messageUuid,
  };
  const store = useWsSessionStore.getState();
  const session = store.sessions[sessionId];
  useWsSessionStore.setState({
    sessions: { ...store.sessions, [sessionId]: { ...session, blocks: [block] } as never },
  });
}

/** A machine that answers: the prompt it is sent shows up in its history. */
function deliverStores(): void {
  ws.deliverPrompt.mockImplementation(
    async (sessionId: string, _text: string, options: { messageUuid: string }) => {
      machineStores(sessionId, options.messageUuid);
    },
  );
}

beforeEach(() => {
  localStorage.clear();
  for (const mock of Object.values(ws)) mock.mockReset();
  for (const setter of [
    ws.setModel,
    ws.setProvider,
    ws.setPermissionMode,
    ws.setAccessMode,
    ws.setThinkingEffort,
  ])
    setter.mockReturnValue(true);
  ws.awaitPendingCommands.mockResolvedValue([]);
  machine.get.mockReset();
  queryClient.clear();
  toasts.info.mockReset();
  useWsSessionStore.setState({ sessions: {} });
  const store = useWsSessionStore.getState();
  for (const [name, mock] of Object.entries(ws))
    vi.spyOn(store, name as keyof typeof ws).mockImplementation(mock as never);
  vi.spyOn(store, "connect").mockImplementation(() => undefined);
  vi.spyOn(store, "requestSlashCommands").mockImplementation(() => undefined);
});

describe("useRemoteSessionBinding", () => {
  it("sends the first prompt once bound, and drops the saved copy once the machine stored it", async () => {
    deliverStores();
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        options: { branchSetup: { kind: "new_worktree", baseBranch: null } },
        selection: { providerId: "claude_code", modelId: "haiku" },
      }),
    );
    seedSession("");
    const onFailed = vi.fn();
    const { rerender } = renderHook(() =>
      useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed),
    );
    expect(ws.deliverPrompt).not.toHaveBeenCalled();
    seedSession("server-1");
    rerender();
    await waitFor(() =>
      expect(ws.deliverPrompt).toHaveBeenCalledWith(SESSION, "fix the bug", {
        branchSetup: { kind: "new_worktree", baseBranch: null },
        messageUuid: UUID,
      }),
    );
    expect(ws.setModel).toHaveBeenCalledWith(SESSION, "haiku", "claude_code");
    expect(ws.setProvider).not.toHaveBeenCalled();
    expect(takeFirstPrompt(SESSION)).toBeNull();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    // A model switch resets the modes there: the composer's go again, even unchanged.
    expect(ws.setPermissionMode).toHaveBeenCalledWith(SESSION, "default");
    // Claude has no access axis: none is sent (it would be refused).
    expect(ws.setAccessMode).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("keeps the saved copy while the machine has not shown the prompt", async () => {
    ws.deliverPrompt.mockResolvedValue(undefined);
    stashFirstPrompt(SESSION, firstPrompt({}));
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalled());
    // On the wire is not stored: a connection lost now must not lose it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(localStorage.getItem(KEY)).not.toBeNull();
    machineStores(SESSION, UUID);
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("sends nothing again when the machine already stored it (a reload after a lost answer)", async () => {
    stashFirstPrompt(SESSION, firstPrompt({}));
    seedSession("server-1");
    machineStores(SESSION, UUID.toUpperCase());
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    expect(ws.deliverPrompt).not.toHaveBeenCalled();
  });

  it("retries a prompt whose arrival is unknown under the same uuid after a reconnect", async () => {
    ws.deliverPrompt.mockImplementationOnce(async () => {
      // The socket drops before the machine shows it.
      const store = useWsSessionStore.getState();
      useWsSessionStore.setState({
        sessions: {
          ...store.sessions,
          [SESSION]: { ...store.sessions[SESSION], isConnected: false } as never,
        },
      });
    });
    stashFirstPrompt(SESSION, firstPrompt({}));
    seedSession("server-1");
    const { rerender } = renderHook(() =>
      useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()),
    );
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(KEY)).not.toBeNull();
    deliverStores();
    seedSession("server-1");
    rerender();
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalledTimes(2));
    expect(ws.deliverPrompt.mock.calls[1]?.[2]).toMatchObject({ messageUuid: UUID });
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("switches provider first, and gives a failed prompt back whole to its composer", async () => {
    ws.deliverPrompt.mockRejectedValue(new Error("closed"));
    const attachments = [
      { base64: "AAAA", fileName: "shot.png", kind: "image" as const, mimeType: "image/png" },
    ];
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        text: "",
        options: { attachments },
        selection: { providerId: "codex", modelId: "gpt-5" },
      }),
    );
    seedSession("server-1");
    const onFailed = vi.fn(() => true);
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed));
    await waitFor(() =>
      expect(onFailed).toHaveBeenCalledWith(
        expect.objectContaining({ text: "", options: { attachments } }),
      ),
    );
    expect(ws.setProvider).toHaveBeenCalledWith(SESSION, "codex", "gpt-5");
    expect(ws.setProvider.mock.invocationCallOrder[0]).toBeLessThan(
      ws.setPermissionMode.mock.invocationCallOrder[0],
    );
    // Back in the composer: never sent on its own, its identity kept for the send from there.
    expect(takeFirstPrompt(SESSION)).toBeNull();
    expect(returnedFirstPrompt(SESSION)?.messageUuid).toBe(UUID);
  });

  it("keeps a refused first prompt's uuid and branch for the composer's next send", async () => {
    ws.awaitPendingCommands.mockResolvedValue(["refused"] satisfies CommandOutcome[]);
    const branchSetup = { kind: "new_worktree" as const, baseBranch: "main" };
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        options: { branchSetup },
        settings: { ...SAME_SETTINGS, permissionMode: "plan" },
      }),
    );
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, () => true));
    await waitFor(() => expect(returnedFirstPrompt(SESSION)).not.toBeNull());
    expect(returnedFirstPrompt(SESSION)).toMatchObject({
      messageUuid: UUID,
      options: { branchSetup },
    });
    // Kept across a reload, and still not sent on its own.
    expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toMatchObject({ returned: true });
    expect(ws.deliverPrompt).not.toHaveBeenCalled();
  });

  it("holds the prompt when the machine refuses a picked setting", async () => {
    ws.awaitPendingCommands.mockResolvedValue(["confirmed", "refused"] satisfies CommandOutcome[]);
    stashFirstPrompt(
      SESSION,
      firstPrompt({ settings: { ...SAME_SETTINGS, permissionMode: "plan" } }),
    );
    seedSession("server-1");
    const onFailed = vi.fn(() => true);
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed));
    await waitFor(() => expect(onFailed).toHaveBeenCalled());
    expect(ws.setPermissionMode).toHaveBeenCalledWith(SESSION, "plan");
    expect(ws.deliverPrompt).not.toHaveBeenCalled();
  });

  it("keeps the prompt for the next connection when a picked setting cannot even leave", async () => {
    ws.setPermissionMode.mockReturnValue(false);
    stashFirstPrompt(
      SESSION,
      firstPrompt({ settings: { ...SAME_SETTINGS, permissionMode: "plan" } }),
    );
    seedSession("server-1");
    const onFailed = vi.fn(() => true);
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed));
    // The store already said the setting could not leave: no second toast, nothing restored.
    await waitFor(() => expect(takeFirstPrompt(SESSION)?.text).toBe("fix the bug"));
    expect(ws.setPermissionMode).toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    expect(ws.deliverPrompt).not.toHaveBeenCalled();
  });

  it("checks the saved history before sending anything", async () => {
    stashFirstPrompt(SESSION, firstPrompt({}));
    seedSession("server-1");
    useWsSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [SESSION]: { ...state.sessions[SESSION], persistedLoaded: false },
      },
    }));
    renderHook(() =>
      useRemoteSessionBinding(
        SESSION,
        99,
        "/data/app",
        true,
        vi.fn(() => true),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ws.deliverPrompt).not.toHaveBeenCalled();

    useWsSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [SESSION]: { ...state.sessions[SESSION], persistedLoaded: true },
      },
    }));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalledTimes(1));
  });

  it("keeps a failed prompt no composer took back, to send when the conversation reopens", async () => {
    ws.deliverPrompt.mockRejectedValueOnce(new Error("closed"));
    stashFirstPrompt(SESSION, firstPrompt({ text: "still here" }));
    seedSession("server-1");
    const onFailed = vi.fn(() => false);
    const first = renderHook(() =>
      useRemoteSessionBinding(SESSION, 99, "/data/app", true, onFailed),
    );
    await waitFor(() => expect(onFailed).toHaveBeenCalled());
    first.unmount();

    deliverStores();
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
    expect(ws.deliverPrompt).toHaveBeenLastCalledWith(SESSION, "still here", {
      messageUuid: UUID,
    });
  });

  it("sends the prompt to the conversation it was started in, even when the view moves on meanwhile", async () => {
    deliverStores();
    let answerCatalog = (): void => undefined;
    machine.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerCatalog = () =>
            resolve({
              providers: [
                {
                  id: "claude_code",
                  profile_capability: null,
                  models: [{ id: "sonnet", supports_fast_mode: true }],
                },
              ],
            });
        }),
    );
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        selection: { providerId: "claude_code", modelId: "sonnet" },
        settings: { ...SAME_SETTINGS, fastMode: true },
      }),
    );
    seedSession("server-1");
    seedSession("server-2", "claude_code", OTHER);
    const { rerender } = renderHook(
      ({ id }: { id: string }) => useRemoteSessionBinding(id, 99, "/data/app", true, vi.fn()),
      { initialProps: { id: SESSION } },
    );
    await waitFor(() => expect(machine.get).toHaveBeenCalled());
    // The user opens another conversation while that machine's catalog is read.
    rerender({ id: OTHER });
    answerCatalog();
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalled());
    expect(ws.deliverPrompt.mock.calls[0]?.[0]).toBe(SESSION);
    expect(ws.setFastMode).toHaveBeenCalledWith(SESSION, true);
  });

  it("sends nothing but the prompt when the session already has every pick", async () => {
    deliverStores();
    stashFirstPrompt(
      SESSION,
      firstPrompt({ text: "as is", selection: { providerId: "claude_code", modelId: "sonnet" } }),
    );
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() =>
      expect(ws.deliverPrompt).toHaveBeenCalledWith(SESSION, "as is", { messageUuid: UUID }),
    );
    for (const setter of [ws.setModel, ws.setProvider, ws.setPermissionMode, ws.setAccessMode])
      expect(setter).not.toHaveBeenCalled();
  });

  it("applies the composer's modes before the prompt when they differ from the machine's", async () => {
    deliverStores();
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        text: "plan it",
        // Codex has an access axis; same provider and model: only what differs is sent.
        selection: { providerId: "codex_cli", modelId: "sonnet" },
        settings: { permissionMode: "plan", accessMode: "fullAccess", thinkingEffort: "high" },
      }),
    );
    seedSession("server-1", "codex_cli");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalled());
    expect(ws.setPermissionMode).toHaveBeenCalledWith(SESSION, "plan");
    expect(ws.setAccessMode).toHaveBeenCalledWith(SESSION, "fullAccess");
    expect(ws.setThinkingEffort).toHaveBeenCalledWith(SESSION, "high");
    const modesSent = ws.setPermissionMode.mock.invocationCallOrder[0];
    expect(modesSent).toBeLessThan(ws.awaitPendingCommands.mock.invocationCallOrder[0]);
    expect(ws.awaitPendingCommands.mock.invocationCallOrder[0]).toBeLessThan(
      ws.deliverPrompt.mock.invocationCallOrder[0],
    );
  });

  it("sends the profile and Fast mode picked here when that machine has them", async () => {
    deliverStores();
    ws.setFastMode.mockResolvedValue(undefined);
    machineOffers(["work"], ["sonnet"]);
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        text: "go",
        selection: { providerId: "claude_code", modelId: "sonnet" },
        settings: { ...SAME_SETTINGS, claudeProfile: "work", fastMode: true },
      }),
    );
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() =>
      expect(ws.deliverPrompt).toHaveBeenCalledWith(SESSION, "go", {
        claudeProfile: "work",
        messageUuid: UUID,
      }),
    );
    expect(ws.setFastMode).toHaveBeenCalledWith(SESSION, true);
    expect(ws.setFastMode.mock.invocationCallOrder[0]).toBeLessThan(
      ws.deliverPrompt.mock.invocationCallOrder[0],
    );
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("says why the profile and Fast mode stay behind when that machine lacks them", async () => {
    deliverStores();
    machineOffers(["home"], []);
    stashFirstPrompt(
      SESSION,
      firstPrompt({
        text: "go",
        selection: { providerId: "claude_code", modelId: "sonnet" },
        settings: { ...SAME_SETTINGS, claudeProfile: "work", fastMode: true },
      }),
    );
    seedSession("server-1");
    renderHook(() => useRemoteSessionBinding(SESSION, 99, "/data/app", true, vi.fn()));
    await waitFor(() => expect(ws.deliverPrompt).toHaveBeenCalled());
    expect(ws.deliverPrompt.mock.calls[0]?.[2]?.claudeProfile).toBeUndefined();
    expect(ws.setFastMode).not.toHaveBeenCalled();
    expect(toasts.info).toHaveBeenCalledTimes(2);
  });
});
