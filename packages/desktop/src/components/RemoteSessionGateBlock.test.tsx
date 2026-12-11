import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteFollow } from "@/api/generated";
import { AgentSessionProvider } from "@/components/agent-session/agent-session-context";
import type { RemoteSessionGate } from "@/lib/session-remote-envelope";
import { RemoteSessionGateBlock } from "./RemoteSessionGateBlock";

const navigate = vi.hoisted(() => vi.fn());
const follows = vi.hoisted(() => ({
  result: { data: undefined, isLoading: false, isError: false } as {
    data: RemoteFollow[] | undefined;
    isLoading: boolean;
    isError: boolean;
  },
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListRemoteFollows: () => follows.result,
}));

const NODE = "7a28576e-2445-43c4-8985-ffb42d503576";
const SESSION = "c86f71b8-2556-40e3-8e78-b4141f235850";
const CONVERSATION = "02e3e8c0-a3d7-49a5-8a71-f00b4a25ec34";

const gate: RemoteSessionGate = {
  nodeId: NODE,
  machineName: "Linux box",
  sessionUuid: SESSION,
  conversationUuid: CONVERSATION,
  title: "Stamp on B",
  kind: "permission",
  requestId: "req-1",
  payload: { request_id: "req-1", tool_name: "Bash", tool_input: { command: "date" } },
};

function follow(pendingGates: string[]): RemoteFollow {
  return {
    node_id: NODE,
    session_uuid: SESSION,
    state: pendingGates.length > 0 ? "waiting" : "running",
    pending_gates: pendingGates,
    follow_gates: true,
    follow_completion: true,
    updated_at: "2026-12-11 10:00:00",
  };
}

function renderGate(): void {
  render(
    <AgentSessionProvider
      value={{
        wsSessionId: "ws-feature-1",
        featureId: 1,
        sendPrompt: () => {},
        openModelPicker: () => {},
      }}
    >
      <RemoteSessionGateBlock gate={gate} />
    </AgentSessionProvider>,
  );
}

describe("RemoteSessionGateBlock", () => {
  beforeEach(() => navigate.mockReset());

  it("stays pending while the other machine still lists the gate", () => {
    follows.result = { data: [follow(["req-1"])], isLoading: false, isError: false };
    renderGate();
    expect(screen.getByText("Parent can respond")).toBeInTheDocument();
    expect(screen.getByText("On Linux box")).toBeInTheDocument();
  });

  it("turns resolved once the gate is answered, here or there", () => {
    follows.result = { data: [follow([])], isLoading: false, isError: false };
    renderGate();
    expect(screen.getByText("Resolved")).toBeInTheDocument();
  });

  it("says the state is unknown when the follow cannot be read", () => {
    follows.result = { data: undefined, isLoading: false, isError: true };
    renderGate();
    expect(screen.getByText("State unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Parent can respond")).toBeNull();
  });

  it("opens the conversation on its machine", async () => {
    follows.result = { data: [follow(["req-1"])], isLoading: false, isError: false };
    renderGate();
    await userEvent.click(screen.getByTitle("Open the conversation on Linux box"));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/machines/$machineId/conversations/$conversationUuid",
        params: { machineId: NODE, conversationUuid: CONVERSATION },
      }),
    );
  });
});
