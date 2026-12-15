import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedLaunch } from "@/api/generated";
import { createTestQueryClient, render, screen } from "@/test-utils";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useDismissedLaunchesStore } from "@/lib/mesh/dismissed-launches";
import { QueuedLaunchRows } from "./QueuedLaunchRows";

const customInstance = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({ customInstance }));
const remote = vi.hoisted(() => ({ all: [] as { uuid: string }[] }));
vi.mock("@/hooks/useRemoteSidebar", () => ({ useRemoteSidebar: () => remote }));
vi.mock("@/lib/mesh/machine-registry", () => ({ refreshMachineSnapshot: vi.fn() }));
const openRemote = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mesh/remote-conversation-route", () => ({
  useOpenRemoteConversation: () => openRemote,
}));

function launch(overrides: Partial<QueuedLaunch>): QueuedLaunch {
  return {
    uuid: "launch-1",
    target_node_id: "node-b",
    target_name: "devbox",
    project_id: 1,
    origin_identity: "github.com/acme/app",
    prompt: "Fix the flaky test\nthen ship",
    attachment_count: 0,
    state: "waiting",
    attempts: 0,
    sent: false,
    requested_by_kind: "device",
    requested_by: "d",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function renderRows(launches: QueuedLaunch[]) {
  const queryClient = createTestQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: Infinity, retry: false } });
  queryClient.setQueryData(["/api/mesh/queue"], launches);
  return render(<QueuedLaunchRows projectId={1} />, { queryClient });
}

beforeEach(() => {
  localStorage.clear();
  useDismissedLaunchesStore.setState({ dismissed: new Set() });
  openRemote.mockReset();
  customInstance.mockReset();
  customInstance.mockResolvedValue({});
  remote.all = [];
  useMachineRegistryStore.setState({ ...INITIAL_MACHINE_REGISTRY, peerIds: ["node-b"] });
});

describe("QueuedLaunchRows", () => {
  it("shows a waiting launch under its project, and cancels it", async () => {
    const { user } = renderRows([launch({}), launch({ uuid: "other", project_id: 2 })]);
    expect(screen.getByText("Fix the flaky test")).toBeInTheDocument();
    expect(screen.getByText("Waiting for devbox")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-queued-launch]")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Retry on devbox" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel the launch on devbox" }));
    expect(customInstance).toHaveBeenCalledWith(
      expect.objectContaining({ url: "/api/mesh/queue/launch-1", method: "DELETE" }),
    );
  });

  it("shows a failed launch's typed error with Retry and Cancel", async () => {
    const { user } = renderRows([
      launch({
        state: "failed",
        sent: true,
        last_error: { code: "MESH_PEER_REFUSED", message: "devbox refused: no such provider" },
      }),
    ]);
    expect(
      screen.getByText("Not started on devbox: devbox refused: no such provider"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel the launch on devbox" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Retry on devbox" }));
    expect(customInstance).toHaveBeenCalledWith(
      expect.objectContaining({ url: "/api/mesh/queue/launch-1/retry", method: "POST" }),
    );
  });

  it("says in the user's words why the other machine refused to switch its folder", () => {
    renderRows([
      launch({
        uuid: "launch-1",
        state: "failed",
        sent: true,
        last_error: {
          code: "MESH_PEER_REFUSED",
          message: "Machine devbox (`n`) refused (409 CHECKOUT_UNCOMMITTED_CHANGES): dirty tree",
          details: { node_id: "n", status: 409, code: "CHECKOUT_UNCOMMITTED_CHANGES" },
        },
      }),
      launch({
        uuid: "launch-2",
        state: "failed",
        sent: true,
        last_error: {
          code: "MESH_PEER_REFUSED",
          message: "Machine devbox (`n`) refused (409 CHECKOUT_AGENT_WORKING): busy",
          details: { node_id: "n", status: 409, code: "CHECKOUT_AGENT_WORKING" },
        },
      }),
    ]);
    expect(
      screen.getByText(
        "Not started on devbox: The project's folder on that machine has uncommitted changes",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Not started on devbox: An agent is working in the project's folder on that machine",
      ),
    ).toBeInTheDocument();
  });

  it("says in the user's words why the other machine refused the launch for good", () => {
    renderRows([
      launch({
        uuid: "launch-1",
        state: "failed",
        sent: true,
        last_error: {
          code: "MESH_PEER_REFUSED",
          message: "Machine devbox (`n`) refused (409 MESH_PROJECT_FOLDER_MISSING): gone",
          details: { node_id: "n", status: 409, code: "MESH_PROJECT_FOLDER_MISSING" },
        },
      }),
    ]);
    expect(
      screen.getByText("Not started on devbox: The project's folder is gone on that machine"),
    ).toBeInTheDocument();
  });

  it("gives way to the remote row once the launch is delivered", () => {
    const delivered = launch({ state: "delivered", sent: true, delivered_conversation_uuid: "c1" });
    const { unmount } = renderRows([delivered]);
    expect(screen.getByText("Started on devbox")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel/ })).not.toBeInTheDocument();
    unmount();
    remote.all = [{ uuid: "c1" }];
    renderRows([delivered]);
    expect(document.querySelector("[data-queued-launches]")).toBeNull();
  });

  it("still lists launches the last unpair failed, with nothing but Cancel", async () => {
    useMachineRegistryStore.setState({ ...INITIAL_MACHINE_REGISTRY, peerIds: [] });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    customInstance.mockResolvedValue([
      launch({
        state: "failed",
        last_error: { code: "MESH_NODE_UNPAIRED", message: "devbox was unpaired" },
      }),
    ]);
    render(<QueuedLaunchRows projectId={1} />, { queryClient });
    expect(
      await screen.findByText("Not started on devbox: devbox was unpaired"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel the launch on devbox" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry on devbox" })).not.toBeInTheDocument();
  });

  it("says a launch sent before its machine was unpaired may have started there", async () => {
    useMachineRegistryStore.setState({ ...INITIAL_MACHINE_REGISTRY, peerIds: [] });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    customInstance.mockResolvedValue([
      launch({
        state: "failed",
        sent: true,
        last_error: { code: "MESH_NODE_UNPAIRED_SENT", message: "devbox was unpaired" },
      }),
    ]);
    render(<QueuedLaunchRows projectId={1} />, { queryClient });
    expect(
      await screen.findByText(
        "devbox was unpaired after this launch was sent: it may have started there anyway",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Not started on devbox/)).not.toBeInTheDocument();
  });

  it("says when the queue cannot be read, and reads it again on Retry", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    customInstance.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([launch({})]);
    const { user } = render(<QueuedLaunchRows projectId={1} />, { queryClient });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't read the launches waiting for other machines",
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Waiting for devbox")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says once, not under every project, that the queue was never read", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    customInstance.mockRejectedValue(new Error("boom"));
    render(
      <>
        <QueuedLaunchRows projectId={1} />
        <QueuedLaunchRows projectId={2} />
      </>,
      { queryClient },
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("keeps a delivered launch whose prompt did not run, to open with that prompt or dismiss", async () => {
    remote.all = [{ uuid: "c1" }];
    const delivered = launch({
      state: "delivered",
      sent: true,
      delivered_conversation_uuid: "c1",
      last_error: { code: "MESH_LAUNCH_PROMPT_NOT_STARTED", message: "the agent did not start" },
    });
    const { user } = renderRows([delivered]);
    expect(
      screen.getByText("Started on devbox, but its prompt did not run: the agent did not start"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Open on devbox with its prompt to send" }),
    );
    expect(openRemote).toHaveBeenCalledWith({ nodeId: "node-b", uuid: "c1" });
    expect(JSON.parse(localStorage.getItem("cadencr:remote-draft:node-b:c1") ?? "null")).toBe(
      "Fix the flaky test\nthen ship",
    );
    // A second Open (the draft untouched meanwhile) does not add the prompt again.
    await user.click(
      screen.getByRole("button", { name: "Open on devbox with its prompt to send" }),
    );
    expect(JSON.parse(localStorage.getItem("cadencr:remote-draft:node-b:c1") ?? "null")).toBe(
      "Fix the flaky test\nthen ship",
    );
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(document.querySelector("[data-queued-launches]")).toBeNull();
  });
});
