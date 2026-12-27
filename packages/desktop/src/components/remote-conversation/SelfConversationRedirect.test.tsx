import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { API_BASE_URL, server } from "@/test/msw-server";
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import { INITIAL_MACHINE_REGISTRY, useMachineRegistryStore } from "@/stores/machine-registry-store";

const mocks = vi.hoisted(() => ({
  navigateToConversation: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/conversation-route", () => ({
  navigateToConversation: mocks.navigateToConversation,
}));
// The peer view is not under test: what matters is that it is not the one shown.
vi.mock("./RemoteConversationSession", () => ({ RemoteConversationSession: () => null }));

const { RemoteConversationView } = await import("./RemoteConversationView");

const UUID = "6f1c2b9e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
const BY_UUID = `${API_BASE_URL}/api/features/by-uuid/${UUID}`;

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  useMachineRegistryStore.setState({ ...INITIAL_MACHINE_REGISTRY, selfId: "node-a" });
});

describe("RemoteConversationView for this machine", () => {
  it("opens a link to one of this machine's conversations in its local route", async () => {
    server.use(http.get(BY_UUID, () => HttpResponse.json({ id: 12, project_id: 3, uuid: UUID })));
    render(<RemoteConversationView nodeId="node-a" uuid={UUID} />);
    await waitFor(() =>
      expect(mocks.navigateToConversation).toHaveBeenCalledWith(mocks.navigate, 3, 12, {
        replace: true,
      }),
    );
    expect(screen.queryByText("This machine is not one of yours")).toBeNull();
  });

  it("says so when this machine has no such conversation", async () => {
    server.use(
      http.get(BY_UUID, () =>
        HttpResponse.json(
          { error: "No conversation on this machine has uuid", code: "FEATURE_UUID_UNKNOWN" },
          { status: 404 },
        ),
      ),
    );
    render(<RemoteConversationView nodeId="node-a" uuid={UUID} />);
    expect(await screen.findByText("This conversation is not on this machine")).toBeInTheDocument();
    expect(mocks.navigateToConversation).not.toHaveBeenCalled();
  });

  it("offers to try again when this machine's service failed to answer", async () => {
    let calls = 0;
    server.use(
      http.get(BY_UUID, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ error: "database is locked", code: "INTERNAL" }, { status: 500 })
          : HttpResponse.json({ id: 12, project_id: 3, uuid: UUID });
      }),
    );
    render(<RemoteConversationView nodeId="node-a" uuid={UUID} />);
    expect(await screen.findByText("This conversation could not be opened")).toBeInTheDocument();
    expect(screen.queryByText("This conversation is not on this machine")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(mocks.navigateToConversation).toHaveBeenCalledWith(mocks.navigate, 3, 12, {
        replace: true,
      }),
    );
  });
});
