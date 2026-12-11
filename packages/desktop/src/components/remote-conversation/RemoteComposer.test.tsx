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

const { RemoteComposer } = await import("./RemoteComposer");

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

function renderComposer(ws: WebSocketSessionControls, reachable = true) {
  render(
    <RemoteComposer
      sessionId={SESSION}
      controls={ws}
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
    expect(ws.deliverPrompt).toHaveBeenCalledWith("hello", { attachments: [image] });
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
