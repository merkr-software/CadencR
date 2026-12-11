import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessageOrigin, Feature } from "@/api/generated";
import { MachineScope } from "@/lib/mesh/machine-scope";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useSidebarPointedFeatureStore } from "@/stores/sidebar-pointed-feature-store";
import { AgentMessageSender } from "./AgentMessageSender";

const { navigate, useGetFeature } = vi.hoisted(() => ({
  navigate: vi.fn(),
  useGetFeature: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeature,
}));

const origin: AgentMessageOrigin = {
  originKind: "session_generated",
  sourceSessionId: 123,
  sourceFeatureId: 45,
  sourceProjectId: 6,
  sourceMessageId: 789,
  note: "spawned helper",
  createdAt: "2026-06-18T12:00:00Z",
};

describe("AgentMessageSender", () => {
  beforeEach(() => {
    navigate.mockReset();
    useGetFeature.mockReturnValue({ data: undefined, isError: false, isLoading: false });
    useSidebarPointedFeatureStore.getState().setPointedFeature(null);
  });

  it("names the sending conversation, lights it up in the sidebar on hover and opens it", async () => {
    const user = userEvent.setup();
    useGetFeature.mockReturnValue({
      data: { id: 45, project_id: 6, title: "Investigate flaky tests", runtime_provider: null },
      isError: false,
      isLoading: false,
    });
    render(<AgentMessageSender origin={origin} />);

    const sender = screen.getByRole("button", {
      name: "Sent by Investigate flaky tests. Open conversation",
    });
    expect(sender).toHaveTextContent("Investigate flaky tests");

    await user.hover(sender);
    expect(useSidebarPointedFeatureStore.getState().pointedFeatureId).toBe(45);
    await user.unhover(sender);
    expect(useSidebarPointedFeatureStore.getState().pointedFeatureId).toBeNull();

    await user.click(sender);
    expect(navigate).toHaveBeenCalledWith({
      to: "/projects/$projectId/features/$featureId",
      params: { projectId: "6", featureId: "45" },
    });
  });

  it("releases the sidebar highlight when it unmounts under the pointer", async () => {
    const user = userEvent.setup();
    useGetFeature.mockReturnValue({
      data: { id: 45, project_id: 6, title: "Investigate flaky tests", runtime_provider: null },
      isError: false,
      isLoading: false,
    });
    const { unmount } = render(<AgentMessageSender origin={origin} />);
    await user.hover(screen.getByRole("button"));
    expect(useSidebarPointedFeatureStore.getState().pointedFeatureId).toBe(45);

    unmount();
    expect(useSidebarPointedFeatureStore.getState().pointedFeatureId).toBeNull();
  });

  it("falls back to a non-clickable session label when the conversation is unavailable", () => {
    useGetFeature.mockReturnValue({ data: undefined, isError: true, isLoading: false });
    render(<AgentMessageSender origin={origin} />);

    const label = screen.getByText("Session 123");
    expect(label).toHaveAttribute("title", "Conversation could not be loaded · spawned helper");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows that the sender is loading", () => {
    useGetFeature.mockReturnValue({ data: undefined, isError: false, isLoading: true });
    render(<AgentMessageSender origin={origin} />);

    expect(screen.getByText("Loading sender…")).toBeInTheDocument();
  });

  it("labels the tab as an agent's and ends it with the time", () => {
    useGetFeature.mockReturnValue({
      data: { id: 45, project_id: 6, title: "Investigate flaky tests", runtime_provider: null },
      isError: false,
      isLoading: false,
    });
    render(<AgentMessageSender origin={origin} sentAt="2020-01-02 09:05:00" />);

    expect(screen.getByText("Agent")).toBeInTheDocument();
    expect(screen.getByText(/^2020\/01\/02 \d{2}:\d{2}$/)).toBeInTheDocument();
  });
});

describe("AgentMessageSender in a conversation of another machine", () => {
  const UUID = "aaaaaaaa-0000-4000-8000-000000000045";

  function listOnNodeB(features: Feature[]): void {
    useMachineRegistryStore.setState({
      snapshots: { "node-b": { projects: [], features, fetchedAt: 0, cached: false } },
    });
  }

  beforeEach(() => {
    navigate.mockReset();
    useGetFeature.mockClear();
    listOnNodeB([
      { id: 45, uuid: UUID, title: "Remote helper", runtime_provider: null } as Feature,
    ]);
  });

  it("names the sender from that machine's list and opens it there", async () => {
    const user = userEvent.setup();
    render(
      <MachineScope nodeId="node-b" featureId={1}>
        <AgentMessageSender origin={origin} />
      </MachineScope>,
    );

    const sender = screen.getByRole("button", {
      name: "Sent by Remote helper. Open conversation",
    });
    expect(useGetFeature).not.toHaveBeenCalled();

    await user.click(sender);
    expect(navigate).toHaveBeenCalledWith({
      to: "/machines/$machineId/conversations/$conversationUuid",
      params: { machineId: "node-b", conversationUuid: UUID },
    });
  });

  it("names a sender that machine no longer lists by its session", () => {
    listOnNodeB([]);
    render(
      <MachineScope nodeId="node-b" featureId={1}>
        <AgentMessageSender origin={origin} />
      </MachineScope>,
    );

    expect(screen.getByText("Session 123")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(useGetFeature).not.toHaveBeenCalled();
  });
});
