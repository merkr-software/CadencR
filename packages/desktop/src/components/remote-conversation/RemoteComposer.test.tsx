import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPromptBarHandle } from "@/components/AgentPromptBar";
import type { AgentPromptBarProps } from "@/components/agent-prompt-bar-types";
import type { WebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { render, screen } from "@/test-utils";

const captured = vi.hoisted(() => ({ props: null as AgentPromptBarProps | null }));
vi.mock("@/components/AgentPromptBar", () => ({
  AgentPromptBar: (props: AgentPromptBarProps) => {
    captured.props = props;
    return <div data-testid="prompt-bar" />;
  },
}));
const localApi = vi.hoisted(() => ({ respondGate: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  respondGate: localApi.respondGate,
  enqueueSessionPrompt: localApi.enqueue,
}));

vi.mock("./RemoteSessionInstruments", () => ({
  RemoteSessionInstruments: () => <div data-testid="remote-instruments" />,
  useRemoteSessionInfo: () => ({ runtimeProvider: "claude_code" }),
}));

const { RemoteComposer } = await import("./RemoteComposer");
const { useFirstPromptProgressStore } = await import("./first-prompt-progress");
const { returnFirstPrompt, returnedFirstPrompt, settleFirstPrompt } =
  await import("@/lib/mesh/pending-first-prompt");
const FIRST_UUID = "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
type Runtime = import("./useRemoteSessionRuntime").RemoteSessionRuntime;

function runtime(overrides: Partial<Runtime> = {}): Runtime {
  return {
    supportsProfiles: false,
    profile: { promptProfile: undefined },
    handlePermissionModeToggle: vi.fn(),
    steeringAcknowledged: true,
    ...overrides,
  } as unknown as Runtime;
}

const SESSION = "ws-remote-node-b-12";

function controls(overrides: Partial<WebSocketSessionControls> = {}): WebSocketSessionControls {
  return {
    sessionId: SESSION,
    deliverPrompt: vi.fn(async () => undefined),
    clearSession: vi.fn(),
    interrupt: vi.fn(),
    respondToPermission: vi.fn(),
    respondToQuestion: vi.fn(),
    approvePlan: vi.fn(),
    requestPlanChanges: vi.fn(),
    closeGate: vi.fn(),
    isCompacting: false,
    pendingRequestId: "req-7",
    pendingQuestions: [],
    pendingPermission: null,
    pendingPlanApproval: null,
    isSubmittingPermission: false,
    contextUsage: null,
    currentSelection: { providerId: "claude_code", modelId: "haiku" },
    ...overrides,
  } as unknown as WebSocketSessionControls;
}

function renderComposer(ws: WebSocketSessionControls, reachable = true, rt = runtime()) {
  render(
    <RemoteComposer
      sessionId={SESSION}
      conversation={{ nodeId: "node-b", uuid: "conv-1" }}
      controls={ws}
      runtime={rt}
      machineName="devbox"
      status="agent"
      reachable={reachable}
      promptBarRef={createRef<AgentPromptBarHandle>()}
    />,
  );
  const props = captured.props;
  if (!props) throw new Error("prompt bar not rendered");
  return props;
}

beforeEach(() => {
  captured.props = null;
  settleFirstPrompt(SESSION);
  localApi.respondGate.mockReset();
  localApi.enqueue.mockReset();
});

describe("RemoteComposer", () => {
  it("sends prompts and attachments over the conversation's machine session", async () => {
    const ws = controls();
    const props = renderComposer(ws);
    expect(props.wsSessionId).toBe(SESSION);
    const image = {
      base64: "aGk=",
      fileName: "a.png",
      kind: "image" as const,
      mimeType: "image/png",
    };
    await props.onSend("hello", [image]);
    expect(ws.deliverPrompt).toHaveBeenCalledWith("hello", {
      attachments: [image],
      claudeProfile: undefined,
    });
  });

  it("sends the profile picked on that machine with each prompt", async () => {
    const ws = controls();
    const rt = runtime({
      supportsProfiles: true,
      profile: { promptProfile: "work" } as Runtime["profile"],
    });
    const props = renderComposer(ws, true, rt);
    await props.onSend("hello");
    expect(ws.deliverPrompt).toHaveBeenCalledWith("hello", {
      attachments: undefined,
      claudeProfile: "work",
    });
  });

  it("queues, drafts and changes the runtime on that machine like a local conversation", () => {
    const rt = runtime();
    const props = renderComposer(
      controls({ sessionDbId: 31, permissionMode: "default" }),
      true,
      rt,
    );
    expect(props.machineSessionId).toBe(31);
    expect(props.machineConversation).toEqual({ nodeId: "node-b", uuid: "conv-1" });
    expect(props.permissionMode).toBe("default");
    expect(props.onPermissionModeToggle).toBe(rt.handlePermissionModeToggle);
    expect(props.onOpenModelPicker).toBeTypeOf("function");
    expect(props.sessionInfo).toEqual({ runtimeProvider: "claude_code" });
    render(<>{props.instrumentLeading}</>);
    expect(screen.getByTestId("remote-instruments")).toBeInTheDocument();
  });

  it("answers gates and stops through the same session, never this machine's API", () => {
    const ws = controls();
    const props = renderComposer(ws);
    props.onPermissionDecision?.("allow_once", undefined, undefined);
    expect(ws.respondToPermission).toHaveBeenCalledWith(
      "req-7",
      "allow_once",
      undefined,
      undefined,
    );
    props.onPlanApprove?.();
    expect(ws.approvePlan).toHaveBeenCalled();
    props.onQuestionResponse?.({ answers: {} } as never);
    expect(ws.respondToQuestion).toHaveBeenCalled();
    props.onStop();
    expect(ws.interrupt).toHaveBeenCalled();
    expect(localApi.respondGate).not.toHaveBeenCalled();
  });

  it("leaves out what only this machine holds", () => {
    const props = renderComposer(controls());
    expect(props.localReferences).toBe(false);
    expect(props.featureId).toBeUndefined();
    expect(props.projectId).toBeUndefined();
    expect(props.sessionId).toBeUndefined();
    expect(props.onScheduleRequest).toBeUndefined();
    expect(props.sideConversations).toBeUndefined();
  });

  it("sends a first prompt given back to it under its uuid, with its branch, once", async () => {
    const branchSetup = { kind: "new_worktree" as const, baseBranch: "main" };
    returnFirstPrompt(SESSION, {
      messageUuid: FIRST_UUID,
      text: "fix the bug",
      options: { branchSetup },
      selection: null,
      settings: { permissionMode: "default", accessMode: "default", thinkingEffort: undefined },
    });
    const ws = controls();
    const props = renderComposer(ws);
    await props.onSend("fix the bug, edited");
    expect(ws.deliverPrompt).toHaveBeenCalledWith("fix the bug, edited", {
      attachments: undefined,
      claudeProfile: undefined,
      messageUuid: FIRST_UUID,
      branchSetup,
    });
    // Sent: the next prompt is a new one.
    await props.onSend("next");
    expect(ws.deliverPrompt).toHaveBeenLastCalledWith("next", {
      attachments: undefined,
      claudeProfile: undefined,
    });
  });

  it("keeps the first prompt's identity when its send fails again", async () => {
    returnFirstPrompt(SESSION, {
      messageUuid: FIRST_UUID,
      text: "fix the bug",
      options: {},
      selection: null,
      settings: { permissionMode: "default", accessMode: "default", thinkingEffort: undefined },
    });
    const ws = controls({ deliverPrompt: vi.fn(async () => Promise.reject(new Error("closed"))) });
    const props = renderComposer(ws);
    await expect(props.onSend("fix the bug")).rejects.toThrow("closed");
    expect(returnedFirstPrompt(SESSION)?.messageUuid).toBe(FIRST_UUID);
    // Given back: the next send carries it again.
    await expect(props.onSend("fix the bug")).rejects.toThrow("closed");
    expect(ws.deliverPrompt).toHaveBeenLastCalledWith(
      "fix the bug",
      expect.objectContaining({ messageUuid: FIRST_UUID }),
    );
  });

  it("sends a second prompt typed while the first is on its way as a new prompt", async () => {
    returnFirstPrompt(SESSION, {
      messageUuid: FIRST_UUID,
      text: "fix the bug",
      options: {},
      selection: null,
      settings: { permissionMode: "default", accessMode: "default", thinkingEffort: undefined },
    });
    let arrive: () => void = () => undefined;
    const deliverPrompt = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (arrive = resolve)))
      .mockResolvedValue(undefined);
    const props = renderComposer(controls({ deliverPrompt }));
    const first = props.onSend("fix the bug");
    // The composer holds other prompts meanwhile, as for the first send.
    expect(useFirstPromptProgressStore.getState().sending[SESSION]).toBe(true);
    await props.onSend("and the tests");
    expect(deliverPrompt).toHaveBeenLastCalledWith("and the tests", {
      attachments: undefined,
      claudeProfile: undefined,
    });
    arrive();
    await first;
    expect(useFirstPromptProgressStore.getState().sending[SESSION]).toBeUndefined();
    expect(deliverPrompt).toHaveBeenCalledWith(
      "fix the bug",
      expect.objectContaining({ messageUuid: FIRST_UUID }),
    );
  });

  it("rejects a failed send so the draft comes back", async () => {
    const ws = controls({ deliverPrompt: vi.fn(async () => Promise.reject(new Error("closed"))) });
    const props = renderComposer(ws);
    await expect(props.onSend("hello")).rejects.toThrow("closed");
  });

  it("is disabled and says so while the machine is offline", () => {
    const props = renderComposer(controls(), false);
    expect(props.disabled).toBe(true);
    expect(screen.getByText("devbox is offline")).toBeInTheDocument();
  });
});
