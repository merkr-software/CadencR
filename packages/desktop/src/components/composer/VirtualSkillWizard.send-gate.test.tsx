import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createTestQueryClient, renderHook, waitFor } from "@/test-utils";
import {
  getGetWorkspaceSettingQueryKey,
  type SetSettingRequest,
  type SettingValueResponse,
  type VirtualSkillPayload,
} from "@/api/generated";
import { CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY } from "@/shared/permission-mode-settings";
import { useAgentPromptBarController } from "../useAgentPromptBarController";
import {
  emptyWorkspaceSettings,
  seedWorkspaceSetting,
  startPendingQuery,
  unsetSettings,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

beforeEach(rejectApiRequests);

const { mockUseListVirtualSkills, mockAgentCatalog, mockSetWorkspaceSetting, mockEnqueue } =
  vi.hoisted(() => ({
    mockUseListVirtualSkills: vi.fn(),
    mockAgentCatalog: vi.fn(),
    mockSetWorkspaceSetting:
      vi.fn<(key: string, body: SetSettingRequest) => Promise<SettingValueResponse>>(),
    mockEnqueue: vi.fn<(content: string, messageUuid: string) => Promise<void>>(),
  }));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListVirtualSkills: (...args: unknown[]) => mockUseListVirtualSkills(...args),
  setWorkspaceSetting: (key: string, body: SetSettingRequest) => mockSetWorkspaceSetting(key, body),
}));

vi.mock("@/api/agentRuntime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/agentRuntime")>()),
  useAgentCatalog: () => mockAgentCatalog(),
}));

vi.mock("@/hooks/usePromptDraft", () => ({
  usePromptDraft: () => ({ saveDraft: vi.fn(), initialDraft: null, draftFeatureId: null }),
}));

vi.mock("@/hooks/usePromptHistory", () => ({
  usePromptHistory: () => ({
    addEntry: vi.fn(),
    history: [],
    historyIndex: -1,
    navigateUp: vi.fn(() => null),
    navigateDown: vi.fn(() => null),
    reset: vi.fn(),
    resetNavigation: vi.fn(),
  }),
}));

vi.mock("@/hooks/usePromptAttachments", () => ({
  usePromptAttachments: () => ({
    attachments: [],
    clearAttachments: vi.fn(),
    saveAttachments: vi.fn(),
    isRestoring: false,
    restoreAttachments: vi.fn(),
  }),
}));

vi.mock("@/hooks/useAgentPromptShortcuts", () => ({
  useAgentPromptShortcuts: vi.fn(),
}));

vi.mock("@/hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

vi.mock("./usePromptQueue", () => ({
  usePromptQueue: () => ({
    available: true,
    items: [],
    enqueue: mockEnqueue,
  }),
}));

const REVIEW_SKILL: VirtualSkillPayload = {
  command: "cadencr:review",
  description: "Spawn an independent reviewer session on this worktree",
  details: "Starts a separate, read-only reviewer session.",
  argument_hint: "unstaged (default) or branch",
  parameters: {
    agent: true,
    worktrees: ["same", "new", "project"],
    machine_worktrees: ["pushed", "new", "project"],
  },
};

beforeEach(() => {
  mockEnqueue.mockReset();
  mockEnqueue.mockResolvedValue(undefined);
  mockSetWorkspaceSetting.mockReset();
  mockSetWorkspaceSetting.mockImplementation(async (_key, body) => ({ value: body.value }));
  mockUseListVirtualSkills.mockReturnValue({
    data: [REVIEW_SKILL],
    isLoading: false,
    isError: false,
  });
  mockAgentCatalog.mockReturnValue({
    data: { providers: [] },
    isLoading: false,
    isError: false,
  });
});

function createWrapper(queryClient: ReturnType<typeof createTestQueryClient>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("VirtualSkillWizard send, queue, and schedule gating", () => {
  it("blocks send, queue, and schedule until a deferred preference GET resolves", async () => {
    const queryClient = createTestQueryClient();
    emptyWorkspaceSettings(queryClient);
    unsetSettings(CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY)(queryClient);
    const resolveGet = startPendingQuery<SettingValueResponse>(
      queryClient,
      getGetWorkspaceSettingQueryKey("virtual_skill_config.review"),
    );

    const onSend = vi.fn();
    const onSplitAction = vi.fn();
    const onScheduleRequest = vi.fn();
    const splitAction = { id: "split", label: "Split", icon: null, onClick: onSplitAction };
    const { result } = renderHook(
      () =>
        useAgentPromptBarController(
          {
            featureId: 1,
            sessionId: 10,
            status: "agent",
            onSend,
            onStop: vi.fn(),
            onScheduleRequest,
          },
          null,
        ),
      { wrapper: createWrapper(queryClient) },
    );

    act(() => {
      result.current.editorActions.handleEditorChange("/cadencr:review branch");
    });

    expect(result.current.sending.skillWizard.status).toBe("loading");
    expect(result.current.sending.canSend).toBe(false);
    expect(result.current.sending.canQueue).toBe(false);
    expect(result.current.sending.scheduleControl?.disabled).toBe(true);

    // Attempting to send, queue, schedule, or submit via Enter / Mod+Enter / split action is ignored.
    act(() => {
      result.current.sending.handleSend();
      result.current.sending.handleEnterSend();
      result.current.sending.handleModEnterSend();
      result.current.sending.handleSplitAction(splitAction);
      result.current.sending.handleQueue();
      result.current.sending.scheduleControl?.requestSchedule();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(onSplitAction).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(onScheduleRequest).not.toHaveBeenCalled();

    // Once GET resolves, actions unblock and deliver the restored worktree flag.
    await act(async () => {
      await resolveGet({ value: JSON.stringify({ worktree: "new" }) });
    });

    expect(result.current.sending.skillWizard.status).toBe("ready");
    expect(result.current.sending.canSend).toBe(true);
    expect(result.current.sending.canQueue).toBe(true);
    expect(result.current.sending.scheduleControl?.disabled).toBe(false);

    act(() => {
      result.current.sending.scheduleControl?.requestSchedule();
    });
    expect(onScheduleRequest).toHaveBeenCalledWith(
      "/cadencr:review --worktree=new branch",
      expect.any(Function),
    );

    await act(async () => {
      result.current.sending.handleSend();
    });
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith("/cadencr:review --worktree=new branch", undefined),
    );
  });

  it("blocks immediate send, queue, and schedule while a deferred preference PUT is in flight", async () => {
    const queryClient = createTestQueryClient();
    emptyWorkspaceSettings(queryClient);
    unsetSettings(CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY)(queryClient);
    seedWorkspaceSetting(
      "virtual_skill_config.review",
      JSON.stringify({ worktree: "new" }),
    )(queryClient);

    const deferredPut = Promise.withResolvers<SettingValueResponse>();
    mockSetWorkspaceSetting.mockReturnValueOnce(deferredPut.promise);

    const onSend = vi.fn();
    const onSplitAction = vi.fn();
    const onScheduleRequest = vi.fn();
    const splitAction = { id: "split", label: "Split", icon: null, onClick: onSplitAction };
    const { result } = renderHook(
      () =>
        useAgentPromptBarController(
          {
            featureId: 1,
            sessionId: 10,
            status: "agent",
            onSend,
            onStop: vi.fn(),
            onScheduleRequest,
          },
          null,
        ),
      { wrapper: createWrapper(queryClient) },
    );

    act(() => {
      result.current.editorActions.handleEditorChange("/cadencr:review branch");
    });

    expect(result.current.sending.skillWizard.status).toBe("ready");

    // Start saving a worktree change and attempt immediate same-tick sends via every entry point.
    act(() => {
      const wizard = result.current.sending.skillWizard;
      if (wizard.status !== "ready") throw new Error("expected ready wizard");
      wizard.setConfig((current) => ({ ...current, worktree: "project" }));
      result.current.sending.handleSend();
      result.current.sending.handleEnterSend();
      result.current.sending.handleModEnterSend();
      result.current.sending.handleSplitAction(splitAction);
      result.current.sending.handleQueue();
      result.current.sending.scheduleControl?.requestSchedule();
    });

    expect(result.current.sending.canSend).toBe(false);
    expect(result.current.sending.canQueue).toBe(false);
    expect(result.current.sending.scheduleControl?.disabled).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    expect(onSplitAction).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(onScheduleRequest).not.toHaveBeenCalled();

    // Once PUT settles, the new worktree is confirmed and actions deliver `--worktree=project`.
    await act(async () => {
      deferredPut.resolve({ value: JSON.stringify({ worktree: "project" }) });
      await deferredPut.promise;
    });

    await waitFor(() => expect(result.current.sending.canSend).toBe(true));

    await act(async () => {
      result.current.sending.handleQueue();
    });
    await waitFor(() =>
      expect(mockEnqueue).toHaveBeenCalledWith(
        "/cadencr:review --worktree=project branch",
        expect.any(String),
      ),
    );
  });

  it("blocks send while a saved agent target awaits catalog validation and unblocks once ready", () => {
    const queryClient = createTestQueryClient();
    emptyWorkspaceSettings(queryClient);
    unsetSettings(CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY)(queryClient);
    seedWorkspaceSetting(
      "virtual_skill_config.review",
      JSON.stringify({ target: { providerId: "codex", modelId: "gpt-5" }, worktree: "new" }),
    )(queryClient);
    mockAgentCatalog.mockReturnValue({ data: undefined, isLoading: true, isError: false });

    const onSend = vi.fn();
    const { result, rerender } = renderHook(
      () =>
        useAgentPromptBarController(
          {
            featureId: 1,
            sessionId: 10,
            status: "agent",
            onSend,
            onStop: vi.fn(),
          },
          null,
        ),
      { wrapper: createWrapper(queryClient) },
    );

    act(() => {
      result.current.editorActions.handleEditorChange("/cadencr:review branch");
    });
    expect(result.current.sending.skillWizard.status).toBe("loading");
    expect(result.current.sending.canSend).toBe(false);
    act(() => {
      result.current.sending.handleEnterSend();
    });
    expect(onSend).not.toHaveBeenCalled();

    mockAgentCatalog.mockReturnValue({ data: { providers: [] }, isLoading: false, isError: false });
    rerender();
    expect(result.current.sending.skillWizard.status).toBe("ready");
    expect(result.current.sending.canSend).toBe(true);
  });
});
