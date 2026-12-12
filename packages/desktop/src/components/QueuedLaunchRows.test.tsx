import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedLaunch } from "@/api/generated";
import { createTestQueryClient, render, screen } from "@/test-utils";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { QueuedLaunchRows } from "./QueuedLaunchRows";

const customInstance = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", () => ({ customInstance }));
const remote = vi.hoisted(() => ({ all: [] as { uuid: string }[] }));
vi.mock("@/hooks/useRemoteSidebar", () => ({ useRemoteSidebar: () => remote }));
vi.mock("@/lib/mesh/machine-registry", () => ({ refreshMachineSnapshot: vi.fn() }));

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
});
